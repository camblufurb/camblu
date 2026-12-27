import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { M3Switch } from '../../components/M3Switch';
import { EnergyCanPreview3D } from '../../components/energy/EnergyCanPreview3D';
import { useToast } from '../../components/ToastProvider';
import { useAppData } from '../../context/AppDataContext';
import {
  DEFAULT_ENERGY_PACK_CONFIG,
  ENERGY_PACK_ROUTE_SLUG,
  FRUKI_IMAGE_BANK_URL,
  normalizeEnergyPackConfig,
} from '../../lib/energyPack';
import {
  requestEnergyCan3dTexture,
  uploadEnergyFlavor2dImage,
} from '../../lib/energyPackStudio';
import { formatBrlFromCents } from '../../lib/validators';
import type { EnergyCanSize, EnergyFlavorItem, EnergyPackConfig } from '../../types/domain';

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

function inputToCents(raw: string, fallback: number): number {
  const normalized = raw.replace(',', '.').trim();
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.round(parsed * 100);
}

export function AdminShopEnergyPackPage() {
  const { energyPackConfig, saveEnergyPackConfig } = useAppData();
  const { notify } = useToast();

  const [draft, setDraft] = useState<EnergyPackConfig>(() => normalizeEnergyPackConfig(energyPackConfig));
  const [price473Input, setPrice473Input] = useState(() => centsToInput(energyPackConfig.sizes['473ml'].unitPriceCents));
  const [price269Input, setPrice269Input] = useState(() => centsToInput(energyPackConfig.sizes['269ml'].unitPriceCents));
  const [fastPriceInput, setFastPriceInput] = useState(() => centsToInput(energyPackConfig.fastPickupPriceCents));
  const [saving, setSaving] = useState(false);
  const [busyFlavorId, setBusyFlavorId] = useState<string | null>(null);
  const [previewSizeByFlavor, setPreviewSizeByFlavor] = useState<Record<string, EnergyCanSize>>({});

  useEffect(() => {
    const norm = normalizeEnergyPackConfig(energyPackConfig);
    setDraft(norm);
    setPrice473Input(centsToInput(norm.sizes['473ml'].unitPriceCents));
    setPrice269Input(centsToInput(norm.sizes['269ml'].unitPriceCents));
    setFastPriceInput(centsToInput(norm.fastPickupPriceCents));
  }, [energyPackConfig]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const next: EnergyPackConfig = {
        ...draft,
        fastPickupPriceCents: inputToCents(fastPriceInput, draft.fastPickupPriceCents),
        sizes: {
          '473ml': {
            ...draft.sizes['473ml'],
            unitPriceCents: inputToCents(price473Input, draft.sizes['473ml'].unitPriceCents),
          },
          '269ml': {
            ...draft.sizes['269ml'],
            unitPriceCents: inputToCents(price269Input, draft.sizes['269ml'].unitPriceCents),
          },
        },
        updatedAt: new Date().toISOString(),
      };
      await saveEnergyPackConfig(next);
      notify('Configurações do Fardo de Energético salvas com sucesso!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao salvar configuração.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const updateFlavor = (id: string, patch: Partial<EnergyFlavorItem>) => {
    setDraft((prev) => ({
      ...prev,
      flavors: prev.flavors.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const toggleFlavorSize = (flavor: EnergyFlavorItem, size: EnergyCanSize) => {
    const has = flavor.sizes.includes(size);
    const nextSizes = has ? flavor.sizes.filter((s) => s !== size) : [...flavor.sizes, size];
    if (nextSizes.length === 0) return;
    updateFlavor(flavor.id, { sizes: nextSizes });
  };

  const handleAddFlavor = () => {
    const newId = `sabor-${Date.now().toString(36)}`;
    setDraft((prev) => ({
      ...prev,
      flavors: [
        ...prev.flavors,
        {
          id: newId,
          name: 'Novo Sabor',
          subtitle: 'Edição especial',
          sizes: ['473ml', '269ml'],
          image2dUrl: '',
          texture3dUrl: '',
          accentHex: '#22c55e',
          active: true,
        },
      ],
    }));
  };

  const handleRemoveFlavor = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      flavors: prev.flavors.filter((f) => f.id !== id),
    }));
  };

  const handleUpload2d = async (flavor: EnergyFlavorItem, file: File | undefined) => {
    if (!file) return;
    setBusyFlavorId(flavor.id);
    try {
      const url = await uploadEnergyFlavor2dImage(file, flavor.id);
      updateFlavor(flavor.id, { image2dUrl: url });
      notify(`Imagem 2D de "${flavor.name}" carregada! Clique em "Transformar 2D em 3D" para gerar a textura.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao enviar imagem 2D.', 'error');
    } finally {
      setBusyFlavorId(null);
    }
  };

  const handleGenerate3dTexture = async (flavor: EnergyFlavorItem) => {
    if (!flavor.image2dUrl) {
      notify('Envie primeiro a imagem 2D deste sabor.', 'info');
      return;
    }
    setBusyFlavorId(flavor.id);
    try {
      const canSize = previewSizeByFlavor[flavor.id] || flavor.sizes[0] || '473ml';
      const textureUrl = await requestEnergyCan3dTexture({
        image2dUrl: flavor.image2dUrl,
        flavorId: flavor.id,
        flavorName: flavor.name,
        canSize,
      });
      updateFlavor(flavor.id, { texture3dUrl: textureUrl });
      notify(`Textura 3D de "${flavor.name}" gerada! Salve as configurações para publicar na Lojinha.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao transformar imagem 2D em 3D.', 'error');
    } finally {
      setBusyFlavorId(null);
    }
  };

  return (
    <div style={{ display: 'grid', gap: '1.35rem' }}>
      {/* Cabeçalho e Toggle Ativar/Desativar */}
      <div
        className="m3-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
        }}
      >
        <div style={{ display: 'grid', gap: '0.25rem' }}>
          <h1 style={{ margin: 0 }}>Fardo de Energético (Sistema 3D)</h1>
          <p className="text-muted" style={{ margin: 0 }}>
            Ative ou desative o produto especial na Lojinha, ajuste preços/metas de desconto e gere texturas 3D dos sabores.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.75rem' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer', fontWeight: 600 }}>
            <M3Switch
              checked={draft.enabled}
              onChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
              ariaLabel="Ativar ou desativar Fardo de Energético na Lojinha"
            />
            <span>{draft.enabled ? 'Ativo na Lojinha' : 'Desativado'}</span>
          </label>
          <Link
            to={`/lojinha/${ENERGY_PACK_ROUTE_SLUG}`}
            target="_blank"
            rel="noopener noreferrer"
            className="m3-btn m3-btn--outlined"
          >
            <Icon name="open_in_new" size={18} />
            <span>Abrir Página</span>
          </Link>
          <button
            type="button"
            className="m3-btn m3-btn--blue btn-primary-25d"
            disabled={saving}
            onClick={handleSave}
          >
            <Icon name="save" size={18} />
            <span>{saving ? 'Salvando...' : 'Salvar Tudo'}</span>
          </button>
        </div>
      </div>

      {/* Link direto para o Banco de Imagens Fruki */}
      <div
        className="m3-card m3-card--tonal"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          border: '1px solid rgba(59, 130, 247, 0.28)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
          <span
            style={{
              inlineSize: '44px',
              blockSize: '44px',
              borderRadius: '14px',
              background: '#3b82f7',
              color: '#ffffff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="photo_library" size={22} />
          </span>
          <div>
            <strong>Banco de Imagens Oficial Fruki (Energéticos Elev)</strong>
            <p className="text-muted" style={{ margin: '0.15rem 0 0', fontSize: '0.88rem' }}>
              Baixe as imagens 2D oficiais das latinhas em alta resolução para subir abaixo e gerar a textura 3D.
            </p>
          </div>
        </div>
        <a
          href={FRUKI_IMAGE_BANK_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="m3-btn m3-btn--blue"
        >
          <Icon name="open_in_new" size={18} />
          <span>Abrir fruki.com.br/banco-de-imagens</span>
        </a>
      </div>

      {/* Preços, Descontos e Entrega */}
      <div className="grid-cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))' }}>
        {/* 473 mL */}
        <div className="m3-card" style={{ display: 'grid', gap: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="local_drink" size={20} className="m3-badge--blue" />
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Lata 473 mL</h2>
          </div>

          <div className="m3-field">
            <label htmlFor="ep-price-473">Preço unitário (R$)</label>
            <input
              id="ep-price-473"
              className="m3-input"
              type="text"
              inputMode="decimal"
              value={price473Input}
              onChange={(e) => setPrice473Input(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <div className="m3-field">
              <label htmlFor="ep-meta-473">Meta p/ desconto (un.)</label>
              <input
                id="ep-meta-473"
                className="m3-input"
                type="number"
                min={1}
                max={100}
                value={draft.sizes['473ml'].discountThreshold}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    sizes: {
                      ...prev.sizes,
                      '473ml': {
                        ...prev.sizes['473ml'],
                        discountThreshold: Math.max(1, Number.parseInt(e.target.value || '6', 10)),
                      },
                    },
                  }))
                }
              />
            </div>

            <div className="m3-field">
              <label htmlFor="ep-disc-473">Desconto (%)</label>
              <input
                id="ep-disc-473"
                className="m3-input"
                type="number"
                min={0}
                max={90}
                value={draft.sizes['473ml'].discountPercent}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    sizes: {
                      ...prev.sizes,
                      '473ml': {
                        ...prev.sizes['473ml'],
                        discountPercent: Math.max(0, Math.min(90, Number.parseInt(e.target.value || '12', 10))),
                      },
                    },
                  }))
                }
              />
            </div>
          </div>
          <span className="m3-field-hint">
            Ex.: {draft.sizes['473ml'].discountThreshold} latinhas ={' '}
            {formatBrlFromCents(
              Math.round(
                inputToCents(price473Input, 725) *
                  draft.sizes['473ml'].discountThreshold *
                  (1 - draft.sizes['473ml'].discountPercent / 100),
              ),
            )}{' '}
            com {draft.sizes['473ml'].discountPercent}% OFF.
          </span>
        </div>

        {/* 269 mL */}
        <div className="m3-card" style={{ display: 'grid', gap: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="local_drink" size={20} className="m3-badge--blue" />
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Lata 269 mL</h2>
          </div>

          <div className="m3-field">
            <label htmlFor="ep-price-269">Preço unitário (R$)</label>
            <input
              id="ep-price-269"
              className="m3-input"
              type="text"
              inputMode="decimal"
              value={price269Input}
              onChange={(e) => setPrice269Input(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <div className="m3-field">
              <label htmlFor="ep-meta-269">Meta p/ desconto (un.)</label>
              <input
                id="ep-meta-269"
                className="m3-input"
                type="number"
                min={1}
                max={100}
                value={draft.sizes['269ml'].discountThreshold}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    sizes: {
                      ...prev.sizes,
                      '269ml': {
                        ...prev.sizes['269ml'],
                        discountThreshold: Math.max(1, Number.parseInt(e.target.value || '12', 10)),
                      },
                    },
                  }))
                }
              />
            </div>

            <div className="m3-field">
              <label htmlFor="ep-disc-269">Desconto (%)</label>
              <input
                id="ep-disc-269"
                className="m3-input"
                type="number"
                min={0}
                max={90}
                value={draft.sizes['269ml'].discountPercent}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    sizes: {
                      ...prev.sizes,
                      '269ml': {
                        ...prev.sizes['269ml'],
                        discountPercent: Math.max(0, Math.min(90, Number.parseInt(e.target.value || '12', 10))),
                      },
                    },
                  }))
                }
              />
            </div>
          </div>
          <span className="m3-field-hint">
            Ex.: {draft.sizes['269ml'].discountThreshold} latinhas ={' '}
            {formatBrlFromCents(
              Math.round(
                inputToCents(price269Input, 689) *
                  draft.sizes['269ml'].discountThreshold *
                  (1 - draft.sizes['269ml'].discountPercent / 100),
              ),
            )}{' '}
            com {draft.sizes['269ml'].discountPercent}% OFF.
          </span>
        </div>

        {/* Entregas e Retirada Rápida */}
        <div className="m3-card" style={{ display: 'grid', gap: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="local_shipping" size={20} className="m3-badge--blue" />
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Entrega & Retirada</h2>
          </div>

          <div className="m3-field">
            <label htmlFor="ep-delivery-day">Dia do mês da entrega padrão</label>
            <input
              id="ep-delivery-day"
              className="m3-input"
              type="number"
              min={1}
              max={28}
              value={draft.deliveryDayOfMonth}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  deliveryDayOfMonth: Math.max(1, Math.min(28, Number.parseInt(e.target.value || '10', 10))),
                }))
              }
            />
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer', fontWeight: 600 }}>
            <M3Switch
              checked={draft.fastPickupEnabled}
              onChange={(checked) => setDraft((prev) => ({ ...prev, fastPickupEnabled: checked }))}
              ariaLabel="Permitir retirada rápida paga"
            />
            <span>Permitir retirada rápida paga</span>
          </label>

          {draft.fastPickupEnabled && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
              <div className="m3-field">
                <label htmlFor="ep-fast-days">Prazo (dias)</label>
                <input
                  id="ep-fast-days"
                  className="m3-input"
                  type="number"
                  min={1}
                  max={30}
                  value={draft.fastPickupDays}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      fastPickupDays: Math.max(1, Math.min(30, Number.parseInt(e.target.value || '5', 10))),
                    }))
                  }
                />
              </div>
              <div className="m3-field">
                <label htmlFor="ep-fast-price">Taxa p/ fardo (R$)</label>
                <input
                  id="ep-fast-price"
                  className="m3-input"
                  type="text"
                  inputMode="decimal"
                  value={fastPriceInput}
                  onChange={(e) => setFastPriceInput(e.target.value)}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sabores e Conversão 2D -> Textura 3D */}
      <div className="m3-card" style={{ display: 'grid', gap: '1.15rem' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
          }}
        >
          <div>
            <h2 style={{ margin: 0 }}>Sabores & Gerador de Textura 3D</h2>
            <p className="text-muted" style={{ margin: '0.2rem 0 0', fontSize: '0.88rem' }}>
              Suba a imagem 2D de cada sabor e use a IA para gerar a textura UV do objeto 3D único otimizado.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              onClick={() => setDraft((prev) => ({ ...prev, flavors: DEFAULT_ENERGY_PACK_CONFIG.flavors }))}
            >
              <Icon name="restart_alt" size={18} />
              <span>Restaurar Sabores Padrão</span>
            </button>
            <button type="button" className="m3-btn m3-btn--blue" onClick={handleAddFlavor}>
              <Icon name="add" size={18} />
              <span>Novo Sabor</span>
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gap: '1rem' }}>
          {draft.flavors.map((flavor) => {
            const isBusy = busyFlavorId === flavor.id;
            const previewSize = previewSizeByFlavor[flavor.id] || flavor.sizes[0] || '473ml';
            return (
              <article
                key={flavor.id}
                className="m3-card m3-card--tonal"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: '1.25rem',
                  alignItems: 'start',
                }}
              >
                <div style={{ display: 'grid', gap: '0.85rem', minInlineSize: 0 }}>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                      gap: '0.7rem',
                      alignItems: 'end',
                    }}
                  >
                    <div className="m3-field">
                      <label htmlFor={`ep-name-${flavor.id}`}>Nome do sabor</label>
                      <input
                        id={`ep-name-${flavor.id}`}
                        className="m3-input"
                        type="text"
                        value={flavor.name}
                        onChange={(e) => updateFlavor(flavor.id, { name: e.target.value })}
                      />
                    </div>
                    <div className="m3-field">
                      <label htmlFor={`ep-sub-${flavor.id}`}>Subtítulo curto</label>
                      <input
                        id={`ep-sub-${flavor.id}`}
                        className="m3-input"
                        type="text"
                        value={flavor.subtitle || ''}
                        onChange={(e) => updateFlavor(flavor.id, { subtitle: e.target.value })}
                      />
                    </div>
                    <div className="m3-field" style={{ maxInlineSize: '90px' }}>
                      <label htmlFor={`ep-color-${flavor.id}`}>Cor</label>
                      <input
                        id={`ep-color-${flavor.id}`}
                        className="m3-input"
                        type="color"
                        value={flavor.accentHex}
                        onChange={(e) => updateFlavor(flavor.id, { accentHex: e.target.value })}
                        style={{ inlineSize: '54px', minBlockSize: '46px', padding: '4px', cursor: 'pointer' }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.75rem' }}>
                    <button
                      type="button"
                      className="m3-chip"
                      aria-pressed={flavor.sizes.includes('473ml')}
                      onClick={() => toggleFlavorSize(flavor, '473ml')}
                    >
                      473 mL
                    </button>
                    <button
                      type="button"
                      className="m3-chip"
                      aria-pressed={flavor.sizes.includes('269ml')}
                      onClick={() => toggleFlavorSize(flavor, '269ml')}
                    >
                      269 mL
                    </button>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer', fontSize: '0.86rem', fontWeight: 600 }}>
                      <M3Switch
                        checked={flavor.active}
                        onChange={(checked) => updateFlavor(flavor.id, { active: checked })}
                        ariaLabel={`Visibilidade do sabor ${flavor.name}`}
                      />
                      <span>{flavor.active ? 'Visível' : 'Oculto'}</span>
                    </label>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label={`Remover sabor ${flavor.name}`}
                      onClick={() => handleRemoveFlavor(flavor.id)}
                      style={{ marginInlineStart: 'auto', color: 'var(--md-sys-color-error)' }}
                    >
                      <Icon name="delete" size={19} />
                    </button>
                  </div>

                  {/* Upload 2D + URL + Botão Transformar 2D em 3D (Roxo IA) */}
                  <div style={{ display: 'grid', gap: '0.55rem' }}>
                    <div className="m3-field">
                      <label htmlFor={`ep-url-${flavor.id}`}>URL da Imagem 2D (ou suba um arquivo abaixo)</label>
                      <input
                        id={`ep-url-${flavor.id}`}
                        className="m3-input"
                        type="url"
                        placeholder="https://..."
                        value={flavor.image2dUrl}
                        onChange={(e) => updateFlavor(flavor.id, { image2dUrl: e.target.value })}
                      />
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', alignItems: 'center' }}>
                      <label className="m3-btn m3-btn--outlined" style={{ cursor: 'pointer', minBlockSize: '40px' }}>
                        <Icon name="upload" size={18} />
                        <span>Subir Imagem 2D</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          style={{ display: 'none' }}
                          disabled={isBusy}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.currentTarget.value = '';
                            void handleUpload2d(flavor, f);
                          }}
                        />
                      </label>

                      <button
                        type="button"
                        className="m3-btn"
                        disabled={isBusy || !flavor.image2dUrl}
                        onClick={() => void handleGenerate3dTexture(flavor)}
                        style={{
                          background: 'linear-gradient(135deg, #7c3aed 0%, #9333ea 100%)',
                          color: '#ffffff',
                          minBlockSize: '40px',
                          opacity: isBusy || !flavor.image2dUrl ? 0.6 : 1,
                        }}
                      >
                        <Icon name="auto_awesome" size={18} />
                        <span>{isBusy ? 'Gerando textura 3D...' : 'Transformar 2D em 3D'}</span>
                      </button>

                      {flavor.texture3dUrl && (
                        <span
                          style={{
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            color: 'var(--md-sys-color-success)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                          }}
                        >
                          <Icon name="check_circle" size={16} />
                          <span>Textura 3D pronta</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Preview 3D em tempo real usando o mesmo objeto 3D único */}
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="m3-label-small text-muted">Preview 3D (arraste para girar)</span>
                    <div style={{ display: 'flex', gap: '0.25rem' }}>
                      {(['473ml', '269ml'] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          className="m3-chip"
                          style={{ minBlockSize: '28px', paddingInline: '0.55rem', fontSize: '0.72rem' }}
                          aria-pressed={previewSize === sz}
                          onClick={() => setPreviewSizeByFlavor((p) => ({ ...p, [flavor.id]: sz }))}
                        >
                          {sz === '473ml' ? '473' : '269'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <EnergyCanPreview3D flavor={flavor} size={previewSize} height={210} allowCrushTest />
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
