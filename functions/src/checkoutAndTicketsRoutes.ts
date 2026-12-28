import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type Stripe from 'stripe';
import { loadServerClubConfig } from './clubConfig.js';
import {
  normalizeServerEnergyPackConfig,
  resolveServerEnergyPackItem,
  SERVER_ENERGY_PACK_PRODUCT_ID,
  type IncomingEnergyPackMeta,
  type ServerEnergyPackConfig,
} from './energyPack.js';
import { PRIMARY_ADMIN_EMAIL, resolveAdminAccess } from './governance.js';
import {
  CLUB_PRICE_MAP,
  computeEventPricing,
  computeShopPricing,
  resolveServerCheckoutMembershipPrice,
  type MembershipCycle,
  type MembershipTier,
} from './pricing.js';
import {
  createAuthMutationRateLimiter,
  createCheckinRateLimiter,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import {
  AppHttpError,
  digitsOnlyServer,
  generateEventCertificateCode,
  generateHighEntropyTicketQrCode,
  installAsyncErrorWrapper,
  isValidCpfServer,
  isValidFirestoreDocId,
  resolveSafeHttpError,
} from './securityHelpers.js';

function isMembershipCurrentlyValid(userData: {
  membershipActive?: boolean;
  membershipValidUntil?: string | null;
}): boolean {
  const validUntil = userData.membershipValidUntil || null;
  return Boolean(
    userData.membershipActive && (!validUntil || new Date(validUntil).getTime() > Date.now()),
  );
}

export function createCheckoutAndTicketsRouter(deps: {
  db: Firestore;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getStripeClient: () => Stripe;
  resolveSiteOrigin: (req: Request) => string;
}): Router {
  const { db, verifyBearerToken, enforceRateLimit, getStripeClient, resolveSiteOrigin } = deps;
  const router = installAsyncErrorWrapper(Router());
  const authMutationLimiter = createAuthMutationRateLimiter();
  const checkinLimiter = createCheckinRateLimiter();

  // Inicia o checkout Stripe (ou emite ingresso gratuito em transação atômica para níveis elegíveis do Clube CAMBLU)
  router.post('/checkout/event', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação Google obrigatória.' });
      return;
    }

    const allowed = await enforceRateLimit(`checkoutEvent_${decoded.uid}`, 20, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas tentativas de inscrição seguidas. Aguarde alguns instantes.' });
      return;
    }

    const { eventId, lotId, paymentMethod } = (req.body || {}) as {
      eventId?: string;
      lotId?: string;
      paymentMethod?: 'stripe_pix' | 'stripe_card';
    };
    if (!isValidFirestoreDocId(eventId) || !lotId || typeof lotId !== 'string') {
      res.status(400).json({ error: 'eventId e lotId são obrigatórios.' });
      return;
    }

    try {
      const [evSnap, userSnap] = await Promise.all([
        db.collection('events').doc(eventId).get(),
        db.collection('users').doc(decoded.uid).get(),
      ]);

      if (!evSnap.exists || !userSnap.exists) {
        res.status(404).json({ error: 'Evento ou usuário não encontrado.' });
        return;
      }

      const evData = evSnap.data()!;
      if (evData.published === false) {
        res.status(400).json({ error: 'Este evento não está disponível para inscrições.' });
        return;
      }

      const userData = userSnap.data()!;
      const lots = (evData.lots || []) as Array<{
        id: string;
        name: string;
        priceCents: number;
        totalQuantity: number;
        soldQuantity: number;
        qrDefinitions: Array<{
          id: string;
          label: string;
          dateTime: string;
          certificateHours: number;
        }>;
      }>;
      const lot = lots.find((l) => l.id === lotId);
      if (!lot || lot.soldQuantity >= lot.totalQuantity) {
        res.status(400).json({ error: 'Lote indisponível ou esgotado.' });
        return;
      }

      const membershipValid = isMembershipCurrentlyValid(userData);
      const serverClubConfig = await loadServerClubConfig(db);
      const pricing = computeEventPricing(
        lot.priceCents,
        evData,
        (userData.membershipTier || 'none') as MembershipTier,
        membershipValid,
        serverClubConfig,
        userData,
      );

      if (pricing.finalCents === 0) {
        const existingTicketSnap = await db
          .collection('tickets')
          .where('ownerUid', '==', decoded.uid)
          .where('eventId', '==', evSnap.id)
          .limit(1)
          .get();
        if (!existingTicketSnap.empty) {
          res.status(409).json({ error: 'Você já possui um ingresso emitido para este evento.' });
          return;
        }

        const ticketId = `tkt-free-${evSnap.id.slice(0, 12)}-${decoded.uid.slice(0, 12)}`;
        const ticketRef = db.collection('tickets').doc(ticketId);

        await db.runTransaction(async (tx) => {
          const [freshEvSnap, freshTicketSnap] = await Promise.all([
            tx.get(evSnap.ref),
            tx.get(ticketRef),
          ]);
          if (freshTicketSnap.exists) {
            throw new AppHttpError(409, 'Você já possui um ingresso emitido para este evento.');
          }
          const freshEvData = freshEvSnap.data() || {};
          const freshLots = (freshEvData.lots || []) as typeof lots;
          const freshLot = freshLots.find((l) => l.id === lot.id);
          if (!freshLot || freshLot.soldQuantity >= freshLot.totalQuantity) {
            throw new AppHttpError(400, 'Lote indisponível ou esgotado.');
          }

          const qrInstances = (freshLot.qrDefinitions || []).map((q, idx) => ({
            qrCode: generateHighEntropyTicketQrCode(evData.slug, idx),
            definitionId: q.id,
            label: q.label,
            dateTime: q.dateTime,
            certificateHours: q.certificateHours,
            checkedInAt: null,
          }));

          tx.set(ticketRef, {
            id: ticketId,
            eventId: evSnap.id,
            eventSlug: evData.slug,
            eventTitle: evData.title,
            lotId: freshLot.id,
            lotName: freshLot.name,
            ownerUid: decoded.uid,
            ownerName: userData.name || '',
            ownerCpf: userData.cpf || '',
            ownerEmail: userData.email || '',
            paidCents: 0,
            discountReason: pricing.reason || 'Gratuidade Clube CAMBLU',
            status: 'valid',
            purchasedAt: new Date().toISOString(),
            transferHistory: [],
            qrInstances,
            qrCodes: qrInstances.map((q) => q.qrCode),
          });

          tx.update(evSnap.ref, {
            lots: freshLots.map((l) =>
              l.id === freshLot.id ? { ...l, soldQuantity: l.soldQuantity + 1 } : l,
            ),
          });
        });

        res.json({ freeIssued: true, ticketId });
        return;
      }

      const siteOrigin = resolveSiteOrigin(req);
      const stripe = getStripeClient();
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        allowed_payment_method_types: paymentMethod === 'stripe_pix' ? ['pix', 'card'] : ['card', 'pix'],
        customer_email: userData.email || decoded.email,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'brl',
              unit_amount: pricing.finalCents,
              product_data: {
                name: `${evData.title} — ${lot.name}`,
                description: pricing.reason || 'Ingresso CAMBLU (taxas Stripe inclusas)',
              },
            },
          },
        ],
        metadata: {
          kind: 'event_ticket',
          uid: decoded.uid,
          eventId: evSnap.id,
          lotId: lot.id,
          discountReason: pricing.reason || '',
        },
        success_url: `${siteOrigin}/meus-ingressos?checkout=success`,
        cancel_url: `${siteOrigin}/eventos/${encodeURIComponent(String(evData.slug || evSnap.id))}?checkout=cancelled`,
      });

      res.json({ checkoutUrl: session.url });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/checkout/event', {
        origin: 'functions -> /api/checkout/event',
        uid: decoded.uid,
        eventId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Falha ao iniciar checkout do evento.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Valida estoque e preços no servidor, grava rascunho em `checkoutDrafts` e cria sessão Stripe Checkout para a Lojinha
  router.post('/checkout/shop', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação Google obrigatória.' });
      return;
    }

    const allowed = await enforceRateLimit(`checkoutShop_${decoded.uid}`, 20, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas tentativas de checkout seguidas. Aguarde alguns instantes.' });
      return;
    }

    const { items, paymentMethod } = (req.body || {}) as {
      items?: Array<{
        productId: string;
        size: string;
        colorName?: string;
        quantity: number;
        extraOptionSelected?: boolean;
        energyPackMeta?: IncomingEnergyPackMeta;
      }>;
      paymentMethod?: 'stripe_pix' | 'stripe_card';
    };
    if (!Array.isArray(items) || items.length === 0 || items.length > 25) {
      res.status(400).json({ error: 'Sacola vazia ou acima do limite permitido.' });
      return;
    }

    try {
      const userSnap = await db.collection('users').doc(decoded.uid).get();
      if (!userSnap.exists) {
        res.status(404).json({ error: 'Perfil do usuário não encontrado.' });
        return;
      }
      const userData = userSnap.data()!;

      let subtotalCents = 0;
      const resolvedItems: Array<{
        productId: string;
        productName: string;
        size: string;
        colorName?: string;
        quantity: number;
        unitPriceCents: number;
        extraOptionSelected?: boolean;
        extraOptionLabel?: string;
        extraOptionDays?: number;
        extraOptionPriceCents?: number;
        energyPackMeta?: Record<string, unknown>;
      }> = [];

      const productCache = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const requestedQtyByVariant = new Map<string, number>();
      let energyPackConfigCache: ServerEnergyPackConfig | null = null;

      for (const item of items) {
        if (
          !item?.productId ||
          !item?.size ||
          typeof item.quantity !== 'number' ||
          !Number.isInteger(item.quantity) ||
          item.quantity < 1 ||
          item.quantity > 20
        ) {
          res.status(400).json({ error: 'Quantidade ou item inválido na sacola.' });
          return;
        }

        const productId = String(item.productId);
        if (productId === SERVER_ENERGY_PACK_PRODUCT_ID) {
          if (!energyPackConfigCache) {
            const epSnap = await db.collection('energyPackConfig').doc('main').get();
            energyPackConfigCache = normalizeServerEnergyPackConfig(
              epSnap.exists ? (epSnap.data() as Record<string, unknown>) : null,
            );
          }
          try {
            const resolvedPack = resolveServerEnergyPackItem(
              energyPackConfigCache,
              item.energyPackMeta,
              item.quantity,
            );
            subtotalCents += resolvedPack.unitPriceCents * resolvedPack.quantity;
            resolvedItems.push(resolvedPack);
          } catch (packErr) {
            res.status(400).json({
              error: packErr instanceof Error ? packErr.message : 'Fardo de Energético inválido.',
            });
            return;
          }
          continue;
        }
        let pSnap = productCache.get(productId);
        if (!pSnap) {
          pSnap = await db.collection('products').doc(productId).get();
          productCache.set(productId, pSnap);
        }
        if (!pSnap.exists || pSnap.data()?.active === false) {
          res.status(400).json({ error: `Produto inválido: ${String(item.productId).slice(0, 60)}` });
          return;
        }
        const pData = pSnap.data()!;
        const variantKey = `${productId}::${item.size}`;
        const nextRequestedQty = (requestedQtyByVariant.get(variantKey) || 0) + item.quantity;
        requestedQtyByVariant.set(variantKey, nextRequestedQty);

        const sizeObj = (pData.sizes || []).find(
          (s: { size: string; stock: number }) => s.size === item.size,
        );
        if (!sizeObj || sizeObj.stock < nextRequestedQty) {
          res.status(400).json({ error: `Estoque insuficiente para ${pData.name} (${item.size}).` });
          return;
        }
        const cleanColorName =
          typeof item.colorName === 'string' && item.colorName.trim()
            ? item.colorName.trim().slice(0, 80)
            : undefined;
        const extraEnabled = Boolean(pData.extraOption?.enabled);
        const extraSelected = Boolean(item.extraOptionSelected) && extraEnabled;
        const extraPriceCents = extraSelected
          ? Math.max(0, Math.round(Number(pData.extraOption?.priceCents || 0)))
          : 0;
        const unitPriceCents = pData.priceCents + extraPriceCents;
        const extraLabel =
          pData.extraOption?.type === 'fast_delivery'
            ? 'Entrega rápida'
            : String(pData.extraOption?.label || 'Adicional');
        const extraDays = Number(pData.extraOption?.deliveryDays || 0);

        subtotalCents += unitPriceCents * item.quantity;
        resolvedItems.push({
          productId: pSnap.id,
          productName: pData.name,
          size: item.size,
          ...(cleanColorName ? { colorName: cleanColorName } : {}),
          quantity: item.quantity,
          unitPriceCents,
          ...(extraSelected
            ? {
                extraOptionSelected: true,
                extraOptionLabel: extraLabel,
                extraOptionDays: extraDays,
                extraOptionPriceCents: extraPriceCents,
              }
            : {}),
        });
      }

      const membershipValid = isMembershipCurrentlyValid(userData);
      const serverClubConfig = await loadServerClubConfig(db);
      const pricing = computeShopPricing(
        subtotalCents,
        (userData.membershipTier || 'none') as MembershipTier,
        membershipValid,
        serverClubConfig,
        userData,
      );
      if (pricing.totalCents < 50) {
        res.status(400).json({ error: 'Valor mínimo para pagamento via Stripe na Lojinha é R$ 0,50.' });
        return;
      }

      const draftId = `draft-${randomUUID()}`;
      await db.collection('checkoutDrafts').doc(draftId).set({
        uid: decoded.uid,
        items: resolvedItems,
        subtotalCents,
        discountCents: pricing.discountCents,
        totalCents: pricing.totalCents,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });

      const siteOrigin = resolveSiteOrigin(req);
      const stripe = getStripeClient();
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        allowed_payment_method_types: paymentMethod === 'stripe_pix' ? ['pix', 'card'] : ['card', 'pix'],
        customer_email: userData.email || decoded.email,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'brl',
              unit_amount: pricing.totalCents,
              product_data: {
                name: 'Pedido Lojinha CAMBLU',
                description: resolvedItems
                  .map((i) => `${i.quantity}x ${i.productName} (${i.size}${i.colorName ? ` · ${i.colorName}` : ''})`)
                  .join(', ')
                  .slice(0, 480),
              },
            },
          },
        ],
        metadata: {
          kind: 'shop_order',
          uid: decoded.uid,
          draftId,
          subtotalCents: String(subtotalCents),
          discountCents: String(pricing.discountCents),
        },
        success_url: `${siteOrigin}/lojinha?checkout=success`,
        cancel_url: `${siteOrigin}/lojinha?checkout=cancelled`,
      });

      res.json({ checkoutUrl: session.url });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/checkout/shop', {
        origin: 'functions -> /api/checkout/shop',
        uid: decoded.uid,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível iniciar o pagamento da Lojinha.' });
    }
  });

  // Cria sessão Stripe Checkout para adesão ao Clube CAMBLU
  router.post('/checkout/membership', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação Google obrigatória.' });
      return;
    }

    const allowed = await enforceRateLimit(`checkoutMembership_${decoded.uid}`, 15, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas tentativas de assinatura seguidas. Aguarde alguns instantes.' });
      return;
    }

    const { tier, cycle } = (req.body || {}) as {
      tier?: Exclude<MembershipTier, 'none'>;
      cycle?: MembershipCycle;
    };
    if (!tier || !cycle || !CLUB_PRICE_MAP[tier]?.[cycle]) {
      res.status(400).json({ error: 'Plano ou ciclo inválido.' });
      return;
    }

    try {
      const [serverClubConfig, userSnap] = await Promise.all([
        loadServerClubConfig(db),
        db.collection('users').doc(decoded.uid).get(),
      ]);
      const userData = userSnap.exists ? userSnap.data() || {} : {};
      const membershipCurrentlyValid = isMembershipCurrentlyValid(userData);
      const { unitAmount } = resolveServerCheckoutMembershipPrice(
        tier,
        cycle,
        userData,
        membershipCurrentlyValid,
        serverClubConfig,
      );
      if (!unitAmount || unitAmount < 50) {
        res.status(400).json({ error: 'Valor do plano inválido para cobrança no Stripe.' });
        return;
      }
      const planDisplayName = serverClubConfig.plans[tier]?.name || tier.toUpperCase();
      const isMonthly = cycle === 'mensal';
      const siteOrigin = resolveSiteOrigin(req);
      const stripe = getStripeClient();

      const session = await stripe.checkout.sessions.create({
        mode: isMonthly ? 'subscription' : 'payment',
        allowed_payment_method_types: isMonthly ? ['card'] : ['card', 'pix'],
        customer_email: decoded.email,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'brl',
              unit_amount: unitAmount,
              ...(isMonthly ? { recurring: { interval: 'month' } } : {}),
              product_data: {
                name: `Clube CAMBLU — Plano ${planDisplayName} (${cycle})`,
              },
            },
          },
        ],
        metadata: {
          kind: 'club_membership',
          uid: decoded.uid,
          tier,
          cycle,
          priceCents: String(unitAmount),
        },
        success_url: `${siteOrigin}/clube/cartao?assinatura=sucesso`,
        cancel_url: `${siteOrigin}/clube?assinatura=cancelada`,
      });

      res.json({ checkoutUrl: session.url });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/checkout/membership', {
        origin: 'functions -> /api/checkout/membership',
        uid: decoded.uid,
        tier,
        cycle,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível iniciar a assinatura do Clube.' });
    }
  });

  // Cancela a assinatura recorrente do Clube CAMBLU no Stripe e desativa o benefício em `users/{uid}`
  router.post('/club/cancel', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação Google obrigatória.' });
      return;
    }

    const allowed = await enforceRateLimit(`clubCancel_${decoded.uid}`, 10, 15 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas solicitações de cancelamento seguidas. Aguarde alguns instantes.' });
      return;
    }

    try {
      const userRef = db.collection('users').doc(decoded.uid);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        res.status(404).json({ error: 'Perfil do usuário não encontrado.' });
        return;
      }

      const userData = userSnap.data()!;
      const subId =
        typeof userData.stripeSubscriptionId === 'string'
          ? userData.stripeSubscriptionId.trim()
          : '';

      let stripeCanceled = false;
      if (subId) {
        try {
          const stripe = getStripeClient();
          const existingSub = await stripe.subscriptions.retrieve(subId);
          if (existingSub && existingSub.status !== 'canceled') {
            await stripe.subscriptions.cancel(subId);
            stripeCanceled = true;
          }
        } catch (stripeErr) {
          const code = (stripeErr as { code?: string })?.code;
          if (code !== 'resource_missing') {
            throw stripeErr;
          }
        }
      }

      const updatedAt = new Date().toISOString();
      await userRef.set(
        {
          membershipActive: false,
          membershipTier: 'none',
          membershipCycle: null,
          membershipPriceCents: null,
          membershipValidUntil: null,
          stripeSubscriptionId: null,
          updatedAt,
        },
        { merge: true },
      );

      res.json({ ok: true, stripeCanceled, updatedAt });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/club/cancel', {
        origin: 'functions -> /api/club/cancel',
        uid: decoded.uid,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível cancelar a assinatura do Clube CAMBLU.' });
    }
  });

  // Transferência atômica de titularidade de ingresso por CPF
  router.post('/tickets/transfer', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação obrigatória.' });
      return;
    }

    const allowed = await enforceRateLimit(`ticketTransfer_${decoded.uid}`, 10, 15 * 60 * 1000, {
      failClosed: true,
    });
    if (!allowed) {
      res.status(429).json({ error: 'Muitas tentativas de transferência seguidas. Aguarde alguns minutos.' });
      return;
    }

    const { ticketId, toCpf } = (req.body || {}) as { ticketId?: string; toCpf?: string };
    const cleanCpf = digitsOnlyServer(toCpf || '');
    if (!isValidFirestoreDocId(ticketId) || !isValidCpfServer(cleanCpf)) {
      res.status(400).json({ error: 'ticketId e CPF válido (11 dígitos) são obrigatórios.' });
      return;
    }

    try {
      const ticketRef = db.collection('tickets').doc(ticketId);
      const preTicketSnap = await ticketRef.get();
      if (!preTicketSnap.exists) {
        res.status(404).json({ error: 'Ingresso não encontrado.' });
        return;
      }
      const preTicketData = preTicketSnap.data()!;
      if (preTicketData.ownerUid !== decoded.uid) {
        res.status(403).json({ error: 'Você não é o titular deste ingresso.' });
        return;
      }
      const preQrs = (preTicketData.qrInstances || []) as Array<{ checkedInAt?: string | null }>;
      if (preQrs.some((q) => Boolean(q.checkedInAt))) {
        res.status(400).json({ error: 'Ingressos com presença já registrada não podem ser transferidos.' });
        return;
      }

      const recipientSnap = await db.collection('users').where('cpf', '==', cleanCpf).limit(2).get();
      if (recipientSnap.empty) {
        res.status(400).json({
          error:
            'Não foi possível concluir a transferência para o destinatário informado. Verifique os dados da conta destinatária.',
        });
        return;
      }
      if (recipientSnap.size > 1) {
        console.error('[CAMBLU-CRITICAL] Conflito de CPF duplicado em /api/tickets/transfer', {
          uid: decoded.uid,
          matches: recipientSnap.size,
        });
        res.status(400).json({
          error:
            'Não foi possível concluir a transferência para o destinatário informado. Entre em contato com o suporte CAMBLU.',
        });
        return;
      }
      const dest = recipientSnap.docs[0].data();
      if (dest.uid === decoded.uid) {
        res.status(400).json({ error: 'O ingresso já pertence à sua conta.' });
        return;
      }

      let updatedTicket: Record<string, unknown> | null = null;

      await db.runTransaction(async (tx) => {
        const tSnap = await tx.get(ticketRef);
        if (!tSnap.exists) throw new AppHttpError(404, 'Ingresso não encontrado.');
        const tData = tSnap.data()!;
        if (tData.ownerUid !== decoded.uid) {
          throw new AppHttpError(403, 'Você não é o titular deste ingresso.');
        }
        const qrs = (tData.qrInstances || []) as Array<{ checkedInAt?: string | null }>;
        if (qrs.some((q) => Boolean(q.checkedInAt))) {
          throw new AppHttpError(400, 'Ingressos com presença já registrada não podem ser transferidos.');
        }

        const logEntry = {
          fromUid: tData.ownerUid,
          fromCpf: tData.ownerCpf,
          toUid: dest.uid,
          toCpf: dest.cpf,
          transferredAt: new Date().toISOString(),
        };
        const nextHistory = [...(tData.transferHistory || []), logEntry];
        tx.update(ticketRef, {
          ownerUid: dest.uid,
          ownerName: dest.name,
          ownerCpf: dest.cpf,
          ownerEmail: dest.email,
          transferHistory: nextHistory,
        });
        updatedTicket = {
          ...tData,
          ownerUid: dest.uid,
          ownerName: dest.name,
          ownerCpf: dest.cpf,
          ownerEmail: dest.email,
          transferHistory: nextHistory,
        };
      });

      res.json({ ok: true, ticket: updatedTicket });
    } catch (err) {
      console.warn('[CAMBLU-API] Falha ao transferir ingresso em /api/tickets/transfer', {
        origin: 'functions -> /api/tickets/transfer',
        uid: decoded.uid,
        ticketId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Falha ao transferir ingresso.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Check-in administrativo de QR Code
  router.post('/tickets/checkin', checkinLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode validar ingressos.' });
      return;
    }

    const allowed = await enforceRateLimit(`ticketCheckin_${decoded?.uid || 'admin'}`, 240, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas leituras seguidas. Aguarde alguns segundos.' });
      return;
    }

    const { qrCode, expectedEventId } = (req.body || {}) as { qrCode?: string; expectedEventId?: string };
    const cleanQr = typeof qrCode === 'string' ? qrCode.trim() : '';
    const cleanExpectedEventId = typeof expectedEventId === 'string' ? expectedEventId.trim() : '';
    if (!cleanQr || cleanQr.length > 160) {
      res.status(400).json({ error: 'qrCode obrigatório.' });
      return;
    }

    try {
      let targetDoc: FirebaseFirestore.QueryDocumentSnapshot | undefined;
      const indexedSnap = await db
        .collection('tickets')
        .where('qrCodes', 'array-contains', cleanQr)
        .limit(1)
        .get();
      if (!indexedSnap.empty) {
        targetDoc = indexedSnap.docs[0];
      } else if (cleanExpectedEventId) {
        const legacySnap = await db.collection('tickets').where('eventId', '==', cleanExpectedEventId).get();
        targetDoc = legacySnap.docs.find((d) =>
          ((d.data().qrInstances || []) as Array<{ qrCode: string }>).some((q) => q.qrCode === cleanQr),
        );
      }

      if (!targetDoc) {
        res.status(404).json({ error: 'QR Code não encontrado.' });
        return;
      }

      const certId = `cert-${targetDoc.id}`;
      const certRef = db.collection('certificates').doc(certId);

      let checkInResult: {
        status: 'ok' | 'already' | 'wrong_event';
        ownerName?: string;
        eventTitle?: string;
        qrLabel?: string;
        totalHours?: number;
        now?: string;
      } = { status: 'ok' };

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(targetDoc!.ref);
        if (!freshSnap.exists) {
          throw new AppHttpError(404, 'Ingresso não encontrado.');
        }
        const tData = freshSnap.data()!;
        if (cleanExpectedEventId && tData.eventId !== cleanExpectedEventId) {
          checkInResult = {
            status: 'wrong_event',
            eventTitle: String(tData.eventTitle || 'outro evento'),
          };
          return;
        }

        const existingQrs = (tData.qrInstances || []) as Array<{
          qrCode: string;
          label?: string;
          certificateHours: number;
          checkedInAt?: string | null;
          checkedInBy?: string | null;
        }>;
        const targetQrInstance = existingQrs.find((q) => q.qrCode === cleanQr);
        if (!targetQrInstance) {
          throw new AppHttpError(404, 'QR Code não encontrado no ingresso.');
        }
        if (targetQrInstance.checkedInAt) {
          checkInResult = {
            status: 'already',
            ownerName: String(tData.ownerName || 'o participante'),
            qrLabel: targetQrInstance.label,
          };
          return;
        }

        const [evSnap, existingCertSnap] = await Promise.all([
          tx.get(db.collection('events').doc(String(tData.eventId))),
          tx.get(certRef),
        ]);
        const evData = evSnap.exists ? evSnap.data() || {} : {};
        const existingCertData = existingCertSnap.exists ? existingCertSnap.data() || {} : null;

        const now = new Date().toISOString();
        const nextQrs = existingQrs.map((q) =>
          q.qrCode === cleanQr && !q.checkedInAt
            ? { ...q, checkedInAt: now, checkedInBy: access.email || PRIMARY_ADMIN_EMAIL }
            : q,
        );
        const qrCodes = nextQrs.map((q) => q.qrCode).filter(Boolean);
        const totalHours = nextQrs
          .filter((q) => Boolean(q.checkedInAt))
          .reduce((acc, q) => acc + (q.certificateHours || 0), 0);

        const certCode =
          typeof existingCertData?.code === 'string' && existingCertData.code.trim()
            ? existingCertData.code
            : generateEventCertificateCode();

        tx.update(freshSnap.ref, { qrInstances: nextQrs, qrCodes });
        tx.set(
          certRef,
          {
            id: certId,
            code: certCode,
            ticketId: targetDoc!.id,
            eventId: tData.eventId,
            eventTitle: tData.eventTitle,
            eventDateLabel: evData.startAt ? new Date(evData.startAt).toLocaleDateString('pt-BR') : 'Blumenau/SC',
            ownerUid: tData.ownerUid,
            ownerName: tData.ownerName,
            ownerCpf: tData.ownerCpf,
            ...(tData.ownerEmail ? { ownerEmail: String(tData.ownerEmail).trim().toLowerCase() } : {}),
            totalHours,
            issuedAt: now,
            templateConfig: evData.certificateTemplate || null,
          },
          { merge: true },
        );

        checkInResult = {
          status: 'ok',
          ownerName: String(tData.ownerName || ''),
          qrLabel: targetQrInstance.label,
          totalHours,
          now,
        };
      });

      if (checkInResult.status === 'wrong_event') {
        res.status(409).json({
          code: 'wrong_event',
          eventTitle: checkInResult.eventTitle,
          error: `QR Code pertence a outro evento (${checkInResult.eventTitle}).`,
        });
        return;
      }
      if (checkInResult.status === 'already') {
        res.status(409).json({
          code: 'already_checked_in',
          ownerName: checkInResult.ownerName,
          qrLabel: checkInResult.qrLabel,
          error: `Presença já registrada anteriormente para ${checkInResult.ownerName}.`,
        });
        return;
      }

      res.json({
        ok: true,
        ownerName: checkInResult.ownerName,
        qrLabel: checkInResult.qrLabel,
        totalHours: checkInResult.totalHours,
        checkedInAt: checkInResult.now,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/tickets/checkin', {
        origin: 'functions -> /api/tickets/checkin',
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Falha ao processar check-in.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  return router;
}
