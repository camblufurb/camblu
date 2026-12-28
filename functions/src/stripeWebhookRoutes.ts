import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import type { Request, RequestHandler, Response } from 'express';
import type Stripe from 'stripe';
import { loadServerClubConfig } from './clubConfig.js';
import { SERVER_ENERGY_PACK_PRODUCT_ID } from './energyPack.js';
import type { MembershipCycle } from './pricing.js';
import {
  addMonthsClamped,
  aggregateShopItemQuantities,
  generateHighEntropyTicketQrCode,
} from './securityHelpers.js';

export function extractSubscriptionId(sub: string | Stripe.Subscription | null | undefined): string | null {
  if (!sub) return null;
  if (typeof sub === 'string') return sub.trim() || null;
  return typeof sub.id === 'string' ? sub.id.trim() || null : null;
}

/**
 * Extrai o timestamp UNIX (segundos) de `current_period_end` de uma assinatura Stripe,
 * compatível tanto com o esquema Basil+ (SDK v18–v23: `items.data[].current_period_end`)
 * quanto com payloads legados (`subscription.current_period_end`).
 */
export function extractSubscriptionPeriodEnd(
  sub: (Stripe.Subscription & { current_period_end?: number | null }) | null | undefined,
): number | null {
  if (!sub) return null;
  const itemEnds = (sub.items?.data ?? [])
    .map((item) => item?.current_period_end)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (itemEnds.length > 0) {
    return Math.max(...itemEnds);
  }
  const legacyEnd = sub.current_period_end;
  return typeof legacyEnd === 'number' && Number.isFinite(legacyEnd) && legacyEnd > 0 ? legacyEnd : null;
}

/**
 * Extrai o ID da assinatura vinculada a uma fatura Stripe (`Stripe.Invoice`),
 * compatível tanto com o esquema Basil+ (`parent.subscription_details.subscription`)
 * quanto com o campo legado (`invoice.subscription`).
 */
export function extractInvoiceSubscriptionId(
  invoice:
    | (Stripe.Invoice & { subscription?: string | Stripe.Subscription | null })
    | null
    | undefined,
): string | null {
  if (!invoice) return null;
  const parentSub = invoice.parent?.subscription_details?.subscription;
  const fromParent = extractSubscriptionId(parentSub as string | Stripe.Subscription | null | undefined);
  if (fromParent) return fromParent;
  return extractSubscriptionId(invoice.subscription);
}

/**
 * Calcula a data de expiração (ISO 8601) do ciclo do Clube usando o fim do período do Stripe
 * ou, na ausência deste, avançando 1 ou 6 meses sem estouro de dia do mês.
 */
export function resolveMembershipPeriodEndIso(
  endUnixSeconds: number | null | undefined,
  cycle: MembershipCycle,
): string {
  if (typeof endUnixSeconds === 'number' && Number.isFinite(endUnixSeconds) && endUnixSeconds > 0) {
    return new Date(endUnixSeconds * 1000).toISOString();
  }
  const months = cycle === 'mensal' ? 1 : 6;
  return addMonthsClamped(new Date(), months).toISOString();
}

export interface StripeWebhookDeps {
  db: Firestore;
  getStripeClient: () => Stripe;
  getWebhookSecret: () => string;
}

/**
 * Cria o handler do Webhook assinado do Stripe (`POST /api/stripe/webhook`).
 * Deve ser registrado ANTES de `express.json()` para preservar `req.rawBody` na verificação criptográfica.
 */
export function createStripeWebhookHandler(deps: StripeWebhookDeps): RequestHandler {
  const { db, getStripeClient, getWebhookSecret } = deps;

  return async (req: Request & { rawBody?: Buffer }, res: Response) => {
    const sig = req.headers['stripe-signature'];
    if (!sig || !req.rawBody) {
      console.warn('[CAMBLU-API] Webhook Stripe sem assinatura ou rawBody', {
        origin: 'functions -> /api/stripe/webhook',
        hasSig: Boolean(sig),
        hasRawBody: Boolean(req.rawBody),
      });
      res.status(400).type('text/plain').send('Missing Stripe signature or raw body');
      return;
    }

    let event: Stripe.Event;
    try {
      const stripe = getStripeClient();
      event = stripe.webhooks.constructEvent(req.rawBody, sig, getWebhookSecret());
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao validar assinatura webhook Stripe', {
        origin: 'functions -> /api/stripe/webhook -> constructEvent',
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      // Não reflete texto da exceção em resposta HTTP (evita js/xss-through-exception e vazamento interno)
      res.status(400).type('text/plain').send('Webhook signature verification failed');
      return;
    }

    try {
      if (
        event.type === 'checkout.session.completed' ||
        event.type === 'checkout.session.async_payment_succeeded'
      ) {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.payment_status !== 'paid') {
          res.json({ received: true, pending: true });
          return;
        }

        const meta = session.metadata || {};
        const kind = meta.kind;
        const uid = meta.uid;

        if (kind === 'event_ticket' && uid && meta.eventId && meta.lotId) {
          const ticketId = `tkt-${session.id.slice(-14)}`;
          const ticketRef = db.collection('tickets').doc(ticketId);
          let fulfillmentIssue: string | null = null;
          await db.runTransaction(async (tx) => {
            fulfillmentIssue = null;
            const existing = await tx.get(ticketRef);
            if (existing.exists) return;
            const evSnap = await tx.get(db.collection('events').doc(meta.eventId));
            const userSnap = await tx.get(db.collection('users').doc(uid));
            if (!evSnap.exists || !userSnap.exists) {
              fulfillmentIssue = !evSnap.exists ? 'event_not_found' : 'user_not_found';
              return;
            }

            const evData = evSnap.data()!;
            const userData = userSnap.data()!;
            const lots = (evData.lots || []) as Array<{
              id: string;
              name: string;
              totalQuantity?: number;
              soldQuantity: number;
              qrDefinitions: Array<{
                id: string;
                label: string;
                dateTime: string;
                certificateHours: number;
              }>;
            }>;
            const lot = lots.find((l) => l.id === meta.lotId);
            if (!lot) {
              fulfillmentIssue = 'lot_not_found';
              return;
            }

            const currentSold = Number(lot.soldQuantity || 0);
            const totalCap = Number(lot.totalQuantity || 0);
            const overallocated = totalCap > 0 && currentSold >= totalCap;
            if (overallocated) {
              fulfillmentIssue = 'lot_overallocated';
            }

            const updatedLots = lots.map((l) =>
              l.id === meta.lotId ? { ...l, soldQuantity: currentSold + 1 } : l,
            );
            const qrInstances = (lot.qrDefinitions || []).map((q, idx) => ({
              qrCode: generateHighEntropyTicketQrCode(evData.slug, idx),
              definitionId: q.id,
              label: q.label,
              dateTime: q.dateTime,
              certificateHours: q.certificateHours,
              checkedInAt: null,
            }));
            tx.update(evSnap.ref, { lots: updatedLots });
            tx.set(ticketRef, {
              id: ticketId,
              eventId: evSnap.id,
              eventSlug: evData.slug,
              eventTitle: evData.title,
              lotId: lot.id,
              lotName: lot.name,
              ownerUid: uid,
              ownerName: userData.name || '',
              ownerCpf: userData.cpf || '',
              ownerEmail: userData.email || '',
              paidCents: session.amount_total || 0,
              discountReason: meta.discountReason || '',
              status: 'valid',
              ...(overallocated ? { overallocated: true } : {}),
              purchasedAt: new Date().toISOString(),
              transferHistory: [],
              qrInstances,
              qrCodes: qrInstances.map((q) => q.qrCode),
            });
          });

          if (fulfillmentIssue) {
            console.error('[CAMBLU-CRITICAL] Alerta de cumprimento de ingresso pago no webhook', {
              sessionId: session.id,
              uid,
              eventId: meta.eventId,
              lotId: meta.lotId,
              issue: fulfillmentIssue,
            });
            await db.collection('fulfillmentAlerts').doc(session.id).set({
              kind: 'event_ticket',
              issue: fulfillmentIssue,
              uid,
              eventId: meta.eventId,
              lotId: meta.lotId,
              amountTotal: session.amount_total || 0,
              resolved: false,
              createdAt: new Date().toISOString(),
            });
          }
        }

        if (kind === 'shop_order' && uid && (meta.draftId || meta.itemsJson)) {
          const orderId = `ord-${session.id.slice(-14)}`;
          const orderRef = db.collection('orders').doc(orderId);
          let items: Array<{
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
          }> = [];
          let subtotalCents = Number(meta.subtotalCents || 0);
          let discountCents = Number(meta.discountCents || 0);
          let draftRef: FirebaseFirestore.DocumentReference | null = null;

          if (meta.draftId) {
            draftRef = db.collection('checkoutDrafts').doc(meta.draftId);
            const draftSnap = await draftRef.get();
            if (draftSnap.exists) {
              const draftData = draftSnap.data() || {};
              if (Array.isArray(draftData.items)) {
                items = draftData.items as typeof items;
              }
              if (typeof draftData.subtotalCents === 'number') subtotalCents = draftData.subtotalCents;
              if (typeof draftData.discountCents === 'number') discountCents = draftData.discountCents;
            }
          }
          if (items.length === 0 && meta.itemsJson) {
            try {
              const parsed = JSON.parse(meta.itemsJson);
              if (Array.isArray(parsed)) {
                items = parsed as typeof items;
              }
            } catch (parseErr) {
              console.error('[CAMBLU-CRITICAL] Metadado itemsJson inválido no webhook Stripe', {
                sessionId: session.id,
                uid,
                message: (parseErr as Error)?.message,
              });
            }
          }

          if (items.length === 0) {
            await db.collection('fulfillmentAlerts').doc(session.id).set({
              kind: 'shop_order',
              issue: 'missing_order_items',
              orderId,
              uid,
              amountTotal: session.amount_total || 0,
              resolved: false,
              createdAt: new Date().toISOString(),
            });
            res.json({ received: true, alertLogged: true });
            return;
          }

          const stockShortages: Array<{ productId: string; size: string; deficit: number }> = [];
          const stockTrackedItems = items.filter((entry) => entry.productId !== SERVER_ENERGY_PACK_PRODUCT_ID);
          const aggregatedItems = aggregateShopItemQuantities(stockTrackedItems);
          const uniqueProductIds = Array.from(new Set(aggregatedItems.map((entry) => entry.productId)));

          await db.runTransaction(async (tx) => {
            // Limpa estado mutável externo no início da callback para segurança em retentativas da transação
            stockShortages.length = 0;

            // O Firestore exige todas as leituras antes de qualquer escrita dentro da transação
            const [existing, userSnap, ...productSnaps] = await Promise.all([
              tx.get(orderRef),
              tx.get(db.collection('users').doc(uid)),
              ...uniqueProductIds.map((pid) => tx.get(db.collection('products').doc(pid))),
            ]);
            if (existing.exists) return;
            const userData = userSnap.data() || {};

            const productMap = new Map<string, FirebaseFirestore.DocumentSnapshot>();
            uniqueProductIds.forEach((pid, idx) => {
              productMap.set(pid, productSnaps[idx]);
            });

            const decrementsByProduct = new Map<string, Map<string, number>>();
            for (const agg of aggregatedItems) {
              let sizeMap = decrementsByProduct.get(agg.productId);
              if (!sizeMap) {
                sizeMap = new Map<string, number>();
                decrementsByProduct.set(agg.productId, sizeMap);
              }
              sizeMap.set(agg.size, (sizeMap.get(agg.size) || 0) + agg.quantity);
            }

            for (const [productId, sizeMap] of decrementsByProduct.entries()) {
              const pSnap = productMap.get(productId);
              if (!pSnap || !pSnap.exists) {
                for (const [size, qty] of sizeMap.entries()) {
                  stockShortages.push({ productId, size, deficit: qty });
                }
                continue;
              }
              const sizes = (pSnap.data()!.sizes || []) as Array<{ size: string; stock: number }>;
              const nextSizes = sizes.map((s) => {
                const decrement = sizeMap.get(s.size) || 0;
                if (decrement <= 0) return s;
                const remaining = s.stock - decrement;
                if (remaining < 0) {
                  stockShortages.push({
                    productId,
                    size: s.size,
                    deficit: Math.abs(remaining),
                  });
                }
                return { ...s, stock: Math.max(0, remaining) };
              });
              tx.update(pSnap.ref, { sizes: nextSizes });
            }

            const colorNotes = items
              .filter((i) => typeof i.colorName === 'string' && i.colorName.trim())
              .map((i) => `${i.productName} (${i.size}): ${i.colorName!.trim()}`)
              .join(' | ');

            tx.set(orderRef, {
              id: orderId,
              buyerUid: uid,
              buyerName: userData.name || '',
              buyerEmail: userData.email || '',
              buyerPhone: userData.phone || '',
              items,
              subtotalCents,
              discountCents,
              totalCents: session.amount_total || 0,
              paymentMethod: session.payment_method_types?.includes('pix') ? 'stripe_pix' : 'stripe_card',
              paymentStatus: 'paid',
              delivered: false,
              ...(colorNotes ? { notes: colorNotes } : {}),
              ...(stockShortages.length > 0 ? { stockShortages } : {}),
              createdAt: new Date().toISOString(),
            });

            if (draftRef) {
              tx.set(
                draftRef,
                { status: 'completed', orderId, completedAt: new Date().toISOString() },
                { merge: true },
              );
            }
          });

          if (stockShortages.length > 0) {
            console.error('[CAMBLU-CRITICAL] Compra da Lojinha concluída com déficit de estoque no webhook', {
              sessionId: session.id,
              orderId,
              uid,
              stockShortages,
            });
            await db.collection('fulfillmentAlerts').doc(session.id).set({
              kind: 'shop_order',
              issue: 'stock_shortage',
              orderId,
              uid,
              stockShortages,
              resolved: false,
              createdAt: new Date().toISOString(),
            });
          }
        }

        if (kind === 'club_membership' && uid && meta.tier && meta.cycle) {
          const cycle = meta.cycle as MembershipCycle;
          const nowIso = new Date().toISOString();
          const newSubId = extractSubscriptionId(session.subscription as string | Stripe.Subscription | null);
          const stripeCustomerId = typeof session.customer === 'string' ? session.customer : null;

          let stripePeriodEndSec: number | null = null;
          if (newSubId) {
            try {
              const subObj = await getStripeClient().subscriptions.retrieve(newSubId);
              stripePeriodEndSec = extractSubscriptionPeriodEnd(subObj);
            } catch {
              // fallback para addMonthsClamped
            }
          }

          const userRef = db.collection('users').doc(uid);
          const existingUserSnap = await userRef.get();
          const existingUserData = existingUserSnap.exists ? existingUserSnap.data() : undefined;

          // Idempotência para entregas duplicadas do webhook Stripe da mesma sessão de checkout
          if (existingUserData?.lastProcessedCheckoutSessionId === session.id) {
            res.json({ received: true, duplicate: true });
            return;
          }

          const prevSubId =
            typeof existingUserData?.stripeSubscriptionId === 'string'
              ? existingUserData.stripeSubscriptionId.trim()
              : '';

          if (prevSubId && prevSubId !== newSubId) {
            await getStripeClient()
              .subscriptions.cancel(prevSubId)
              .catch((cancelErr) => {
                console.warn('[CAMBLU-API] Falha não-crítica ao cancelar assinatura Stripe anterior do usuário', {
                  uid,
                  prevSubId,
                  message: (cancelErr as Error)?.message,
                });
              });
          }

          const metaPriceCents = Number(meta.priceCents);
          const resolvedPaidPriceCents =
            Number.isFinite(metaPriceCents) && metaPriceCents >= 50
              ? Math.round(metaPriceCents)
              : typeof session.amount_total === 'number' && session.amount_total >= 50
                ? Math.round(session.amount_total)
                : null;

          const serverClubConfig = await loadServerClubConfig(db);
          const currentTierBenefits =
            serverClubConfig.plans[meta.tier as keyof typeof serverClubConfig.plans]?.benefitsConfig;
          const keepExistingBenefits =
            existingUserData?.membershipActive === true &&
            existingUserData?.membershipTier === meta.tier &&
            existingUserData?.membershipBenefitsConfig;
          const resolvedBenefitsSnapshot = keepExistingBenefits
            ? existingUserData.membershipBenefitsConfig
            : currentTierBenefits;

          await userRef.set(
            {
              membershipTier: meta.tier,
              membershipCycle: cycle,
              ...(resolvedPaidPriceCents !== null ? { membershipPriceCents: resolvedPaidPriceCents } : {}),
              ...(resolvedBenefitsSnapshot ? { membershipBenefitsConfig: resolvedBenefitsSnapshot } : {}),
              membershipActive: true,
              membershipSubscribedAt: nowIso,
              membershipValidUntil: resolveMembershipPeriodEndIso(stripePeriodEndSec, cycle),
              stripeCustomerId,
              stripeSubscriptionId: newSubId,
              lastProcessedCheckoutSessionId: session.id,
              lastPaymentFailedAt: FieldValue.delete(),
              updatedAt: nowIso,
            },
            { merge: true },
          );
        }
      }

      if (event.type === 'invoice.paid' || event.type === 'invoice.payment_succeeded') {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = extractInvoiceSubscriptionId(invoice);
        if (subId) {
          const snap = await db
            .collection('users')
            .where('stripeSubscriptionId', '==', subId)
            .limit(1)
            .get();
          if (!snap.empty) {
            const userDoc = snap.docs[0];
            const uData = userDoc.data();
            const linePeriodEnd = invoice.lines?.data?.[0]?.period?.end;
            let periodEndSec: number | null | undefined =
              typeof linePeriodEnd === 'number' ? linePeriodEnd : undefined;
            if (!periodEndSec) {
              const subObj = await getStripeClient().subscriptions.retrieve(subId).catch(() => null);
              periodEndSec = extractSubscriptionPeriodEnd(subObj);
            }
            const nextValidUntil = resolveMembershipPeriodEndIso(
              periodEndSec,
              (uData.membershipCycle || 'mensal') as MembershipCycle,
            );
            await userDoc.ref.update({
              membershipActive: true,
              membershipValidUntil: nextValidUntil,
              lastPaymentFailedAt: FieldValue.delete(),
              updatedAt: new Date().toISOString(),
            });
          }
        }
      }

      if (event.type === 'invoice.payment_failed') {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = extractInvoiceSubscriptionId(invoice);
        if (subId) {
          const snap = await db
            .collection('users')
            .where('stripeSubscriptionId', '==', subId)
            .limit(1)
            .get();
          if (!snap.empty) {
            console.warn('[CAMBLU-API] Falha de cobrança recorrente no Clube CAMBLU', {
              uid: snap.docs[0].id,
              subId,
              attemptCount: invoice.attempt_count,
            });
            await snap.docs[0].ref.update({
              lastPaymentFailedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
          }
        }
      }

      if (event.type === 'customer.subscription.deleted') {
        const sub = event.data.object as Stripe.Subscription;
        const snap = await db
          .collection('users')
          .where('stripeSubscriptionId', '==', sub.id)
          .limit(1)
          .get();
        if (!snap.empty) {
          await snap.docs[0].ref.update({
            membershipActive: false,
            membershipTier: 'none',
            membershipCycle: null,
            membershipPriceCents: null,
            membershipBenefitsConfig: null,
            membershipValidUntil: null,
            stripeSubscriptionId: null,
            updatedAt: new Date().toISOString(),
          });
        }
      }

      res.json({ received: true });
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao processar webhook Stripe', {
        eventType: event.type,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Falha interna ao processar evento de pagamento.' });
    }
  };
}
