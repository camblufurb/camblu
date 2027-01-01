import { useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/ToastProvider';
import { useAppData } from '../../context/AppDataContext';
import { AnaisSpineFace } from '../../components/anais/AnaisSpineFace';
import { AnaisCoverCropDialog } from '../../components/anais/AnaisCoverCropDialog';
import { uploadPublicImageFile } from '../../lib/storageUpload';
import {
  extractRomanEdition,
  extractSpineColorsFromSource,
  getFallbackSpinePalette,
  isValidSpinePalette,
  normalizeEditionRoman,
  resolveAnaisDisplayMeta,
} from '../../lib/anaisSpine';
import type { AnaisEdition, AnaisSpinePalette } from '../../types/domain';

/**
 * Página administrativa para publicar e editar edições dos anais da SECIMED com link PDF personalizado,
 * envio de capa e prévia dinâmica da lombada em Castoro Titling.
 */
export function AdminAnaisPage() {
  const { anais, saveAnais } = useAppData();
  const { notify } = useToast();

  const [editingId, setEditingId] = useState<string | null>(null);
  const editingIdRef = useRef<string | null>(null);
  const [anaisTitle, setAnaisTitle] = useState('');
  const [anaisYear, setAnaisYear] = useState(2026);
  const [anaisEditionRoman, setAnaisEditionRoman] = useState('');
  const [anaisVolume, setAnaisVolume] = useState('');
  const [anaisPdf, setAnaisPdf] = useState('');
  const [anaisCover, setAnaisCover] = useState('');
  const [anaisSpineColors, setAnaisSpineColors] = useState<AnaisSpinePalette | undefined>(undefined);
  const [anaisSummary, setAnaisSummary] = useState('');
  const [cropSourceFile, setCropSourceFile] = useState<File | null>(null);
  const [cropDialogOpen, setCropDialogOpen] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);

  const suggestedMeta = useMemo(
    () =>
      resolveAnaisDisplayMeta({
        editionTitle: anaisTitle,
        year: anaisYear,
        editionRoman: anaisEditionRoman,
        volume: anaisVolume,
      }),
    [anaisEditionRoman, anaisTitle, anaisVolume, anaisYear],
  );

  const suggestedRoman = useMemo(
    () => extractRomanEdition(anaisTitle, anaisYear) || 'XXIII',
    [anaisTitle, anaisYear],
  );

  const previewPalette = useMemo(
    () => anaisSpineColors ?? getFallbackSpinePalette(anaisYear, editingId || 'preview'),
    [anaisSpineColors, anaisYear, editingId],
  );

  const resetForm = () => {
    editingIdRef.current = null;
    setEditingId(null);
    setAnaisTitle('');
    setAnaisYear(2026);
    setAnaisEditionRoman('');
    setAnaisVolume('');
    setAnaisPdf('');
    setAnaisCover('');
    setAnaisSpineColors(undefined);
    setAnaisSummary('');
    setCropSourceFile(null);
    setCropDialogOpen(false);
  };

  const loadForEdit = (item: AnaisEdition) => {
    editingIdRef.current = item.id;
    setEditingId(item.id);
    setAnaisTitle(item.editionTitle);
    setAnaisYear(item.year);
    setAnaisEditionRoman(item.editionRoman || '');
    setAnaisVolume(item.volume || '');
    setAnaisPdf(item.pdfUrl);
    setAnaisCover(item.coverImageUrl || '');
    setAnaisSpineColors(item.spineColors);
    setAnaisSummary(item.summary);
    setCropSourceFile(null);
    setCropDialogOpen(false);
    if (item.coverImageUrl && !isValidSpinePalette(item.spineColors)) {
      const fallback = getFallbackSpinePalette(item.year, item.id);
      void extractSpineColorsFromSource(item.coverImageUrl, fallback).then((palette) => {
        if (editingIdRef.current === item.id) {
          setAnaisSpineColors(palette);
        }
      });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCoverSelect = (file: File | undefined) => {
    if (!file) return;
    if (file.type && !/^image\/(jpeg|png|webp|gif|avif)$/i.test(file.type)) {
      notify('Formato de imagem não permitido. Envie JPG, PNG, WEBP, GIF ou AVIF.', 'error');
      return;
    }
    if (!file.size || file.size > 10 * 1024 * 1024) {
      notify('A imagem deve ter no máximo 10 MB.', 'error');
      return;
    }
    setCropSourceFile(file);
    setCropDialogOpen(true);
  };

  const handleConfirmCroppedCover = async ({
    file,
    palette,
  }: {
    file: File;
    palette: AnaisSpinePalette;
  }) => {
    setUploadingCover(true);
    try {
      const uploaded = await uploadPublicImageFile(file, 'anais', editingId || 'cover');
      setAnaisCover(uploaded.url);
      setAnaisSpineColors(palette);
      setCropDialogOpen(false);
      notify('Capa recortada em A4 e paleta da lombada atualizada!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao enviar capa dos Anais.', 'error');
    } finally {
      setUploadingCover(false);
    }
  };

  const handleSaveAnais = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!anaisTitle.trim()) return;
    const existing = editingId ? anais.find((item) => item.id === editingId) : undefined;
    const rec: AnaisEdition = {
      ...(existing || {}),
      id: existing?.id || `anais-${Date.now().toString(36)}`,
      editionTitle: anaisTitle.trim(),
      year: anaisYear,
      editionRoman: normalizeEditionRoman(anaisEditionRoman) || undefined,
      volume: anaisVolume.trim() || undefined,
      issn: existing?.issn || '3086-612X',
      summary: anaisSummary.trim() || 'Anais publicados em acesso aberto sob licença CC BY-NC 4.0.',
      pdfUrl: anaisPdf.trim() || 'https://drive.google.com/',
      coverImageUrl: anaisCover.trim() || undefined,
      spineColors: anaisCover.trim() ? anaisSpineColors : undefined,
      zenodoUrl: existing?.zenodoUrl || 'https://zenodo.org/communities/secimedfurb/',
      publishedAt: existing?.publishedAt || new Date().toISOString().slice(0, 10),
    };
    await saveAnais(rec);
    resetForm();
    notify(
      existing
        ? 'Edição dos Anais atualizada com sucesso!'
        : 'Edição dos Anais publicada em /secimed/anais-secimed!',
    );
  };

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
      <header style={{ display: 'grid', gap: '0.35rem' }}>
        <h1>Anais SECIMED (ISSN 3086-612X)</h1>
        <p className="text-muted">Submeta ou edite cada edição com sua capa própria e link direto para o PDF oficial.</p>
      </header>

      <div className="grid-two">
        <form onSubmit={handleSaveAnais} className="m3-card" style={{ display: 'grid', gap: '0.85rem', alignContent: 'start' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <h2>{editingId ? 'Editar Edição Selecionada' : 'Nova Edição'}</h2>
            {editingId && (
              <button type="button" className="m3-btn m3-btn--outlined" style={{ minBlockSize: '36px' }} onClick={resetForm}>
                Cancelar edição
              </button>
            )}
          </div>

          <div className="m3-field">
            <label htmlFor="an-title">Título da edição</label>
            <input id="an-title" className="m3-input" required value={anaisTitle} onChange={(e) => setAnaisTitle(e.target.value)} />
          </div>
          <div className="m3-field">
            <label htmlFor="an-year">Ano</label>
            <input id="an-year" type="number" className="m3-input" value={anaisYear} onChange={(e) => setAnaisYear(Number(e.target.value))} />
          </div>
          <div className="grid-two" style={{ gap: '0.75rem' }}>
            <div className="m3-field">
              <label htmlFor="an-roman">Edição (romano ou número, opcional)</label>
              <input
                id="an-roman"
                className="m3-input"
                placeholder={`Ex.: ${suggestedRoman} ou 23`}
                value={anaisEditionRoman}
                onChange={(e) => setAnaisEditionRoman(e.target.value)}
              />
            </div>
            <div className="m3-field">
              <label htmlFor="an-volume">Volume (opcional)</label>
              <input
                id="an-volume"
                className="m3-input"
                placeholder={`Auto: ${suggestedMeta.volumeLabel}`}
                value={anaisVolume}
                onChange={(e) => setAnaisVolume(e.target.value)}
              />
            </div>
          </div>
          <div className="m3-field">
            <label htmlFor="an-pdf">URL do PDF próprio desta edição</label>
            <input id="an-pdf" type="url" className="m3-input" required placeholder="https://..." value={anaisPdf} onChange={(e) => setAnaisPdf(e.target.value)} />
          </div>
          <div className="m3-field">
            <label htmlFor="an-cover-file">Upload de imagem de capa dos Anais (recorte A4)</label>
            <input
              id="an-cover-file"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              onChange={(e) => {
                handleCoverSelect(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </div>
          {(anaisCover || anaisTitle.trim()) && (
            <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="anais-spine-preview-box" aria-label="Prévia dinâmica da lombada">
                <AnaisSpineFace meta={suggestedMeta} palette={previewPalette} />
              </div>
              {anaisCover && (
                <>
                  <img
                    src={anaisCover}
                    alt="Prévia da capa dos Anais em proporção A4"
                    style={{
                      inlineSize: '9.25rem',
                      aspectRatio: '210 / 297',
                      objectFit: 'cover',
                      borderRadius: '4px',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  />
                  <div style={{ display: 'grid', gap: '0.35rem', justifyItems: 'start' }}>
                    {cropSourceFile && (
                      <button
                        type="button"
                        className="m3-btn m3-btn--outlined"
                        style={{ minBlockSize: '36px' }}
                        onClick={() => setCropDialogOpen(true)}
                      >
                        <Icon name="crop" size={17} />
                        <span>Ajustar recorte A4</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="m3-btn m3-btn--text"
                      style={{ color: 'var(--md-sys-color-error)' }}
                      onClick={() => {
                        setAnaisCover('');
                        setAnaisSpineColors(undefined);
                        setCropSourceFile(null);
                      }}
                    >
                      <Icon name="delete" size={17} />
                      <span>Remover capa</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          <div className="m3-field">
            <label htmlFor="an-sum">Resumo editorial</label>
            <textarea id="an-sum" className="m3-textarea" value={anaisSummary} onChange={(e) => setAnaisSummary(e.target.value)} />
          </div>
          <button type="submit" className="m3-btn m3-btn--blue" style={{ justifySelf: 'start' }}>
            <Icon name={editingId ? 'save' : 'menu_book'} size={18} />
            <span>{editingId ? 'Salvar Alterações' : 'Publicar Edição'}</span>
          </button>
        </form>

        <article className="m3-card" style={{ display: 'grid', gap: '0.75rem', alignContent: 'start' }}>
          <h2>Edições Publicadas ({anais.length})</h2>
          {anais.map((item) => {
            const meta = resolveAnaisDisplayMeta(item);
            return (
              <div
                key={item.id}
                className="m3-card m3-card--tonal"
                style={{
                  padding: '0.85rem 1rem',
                  display: 'flex',
                  gap: '0.75rem',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', minInlineSize: 0, flex: '1 1 12rem' }}>
                  {item.coverImageUrl && (
                    <img
                      src={item.coverImageUrl}
                      alt={item.editionTitle}
                      style={{ inlineSize: '3.25rem', blockSize: '3.25rem', objectFit: 'cover', borderRadius: '0.45rem', flexShrink: 0 }}
                    />
                  )}
                  <div style={{ minInlineSize: 0 }}>
                    <strong style={{ display: 'block' }}>{item.editionTitle}</strong>
                    <span className="text-muted" style={{ fontSize: '0.82rem' }}>
                      {meta.volumeLabel} · {meta.editionLabel} · Ano {item.year} · ISSN {item.issn}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  className="m3-btn m3-btn--blue"
                  style={{ minBlockSize: '36px', flexShrink: 0 }}
                  onClick={() => loadForEdit(item)}
                >
                  <Icon name="edit" size={16} />
                  <span>Editar</span>
                </button>
              </div>
            );
          })}
        </article>
      </div>

      <AnaisCoverCropDialog
        open={cropDialogOpen}
        file={cropSourceFile}
        meta={suggestedMeta}
        fallbackPalette={getFallbackSpinePalette(anaisYear, editingId || 'cover')}
        busy={uploadingCover}
        onCancel={() => {
          if (!uploadingCover) setCropDialogOpen(false);
        }}
        onConfirm={handleConfirmCroppedCover}
      />
    </div>
  );
}
