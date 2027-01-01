import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { FullDeliveryIcon } from '../../components/FullDeliveryIcon';
import { M3Dialog } from '../../components/M3Dialog';
import { M3SplitButton } from '../../components/M3SplitButton';
import { useToast } from '../../components/ToastProvider';
import { useAppData } from '../../context/AppDataContext';
import {
  buildDynamicProductShotPlans,
  compressImageToInlinePayload,
  fetchAvailableFurbReferences,
  persistProductGalleryImage,
  requestNanoBananaProductImages,
  requestProductDescriptionWithGemini,
  uploadFurbReferenceFilesToStorage,
  type CompressedUploadAsset,
  type FurbReferenceAsset,
  type GeneratedProductAiImageResult,
  type ProductAiShotType,
} from '../../lib/productAiStudio';
import { generateAndPersistIsolatedProductPng } from '../../lib/isolatedProductCutout';
import { getProductSlug, slugifyProductName } from '../../lib/shopHelpers';
import { formatBrlFromCents } from '../../lib/validators';
import type {
  ProductExtraOption,
  ProductExtraOptionType,
  ProductSizeStock,
  ShopProduct,
  ShopProductImageBlocks,
} from '../../types/domain';

type BlockKey = ProductAiShotType;

type BlockImagesMap = Record<BlockKey, string[]>;
type BlockOptionsMap = Record<BlockKey, GeneratedProductAiImageResult[]>;

const PRESET_SHOP_CATEGORIES = [
  'Camisetas',
  'Inverno',
  'Papelaria',
  'Acessórios',
] as const;

const OTHER_CATEGORY_VALUE = '__other__';

const DEFAULT_PRODUCT_SIZES: ProductSizeStock[] = [
  { size: 'P', stock: 10 },
  { size: 'M', stock: 15 },
  { size: 'G', stock: 10 },
  { size: 'GG', stock: 5 },
];

const SIZE_SUGGESTIONS = [
  'PP',
  'P',
  'M',
  'G',
  'GG',
  'XG',
  'XXG',
  'Único',
  'Baby Look P',
  'Baby Look M',
  'Baby Look G',
];

const BLOCK_SPECS: Array<{ key: BlockKey; title: string }> = [
  { key: 'furb_individual', title: '1. Estudante sozinho' },
  { key: 'furb_group', title: '2. Grupo de pessoas' },
  { key: 'studio_gradient', title: '3. Produto isolado' },
];

const EMPTY_BLOCKS: BlockImagesMap = {
  furb_individual: [],
  furb_group: [],
  studio_gradient: [],
};

const EMPTY_OPTIONS: BlockOptionsMap = {
  furb_individual: [],
  furb_group: [],
  studio_gradient: [],
};

function resolveInitialBlocks(product: ShopProduct): BlockImagesMap {
  if (product.imageBlocks) {
    return {
      furb_individual: [...(product.imageBlocks.furb_individual || [])],
      furb_group: [...(product.imageBlocks.furb_group || [])],
      studio_gradient: [...(product.imageBlocks.studio_gradient || [])],
    };
  }
  const blocks: BlockImagesMap = {
    furb_individual: [],
    furb_group: [],
    studio_gradient: [],
  };
  for (const url of product.images || []) {
    if (url.includes('furb_individual')) blocks.furb_individual.push(url);
    else if (url.includes('furb_group')) blocks.furb_group.push(url);
    else blocks.studio_gradient.push(url);
  }
  return blocks;
}

export function AdminShopProductsPage() {
  const { products, saveProduct } = useAppData();
  const { notify } = useToast();
  const [activeTab, setActiveTab] = useState<'catalog' | 'form'>('catalog');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [prodName, setProdName] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodPrice, setProdPrice] = useState('55.00');
  const [prodCategory, setProdCategory] = useState<string>('Camisetas');
  const [customCategory, setCustomCategory] = useState<string>('');
  const [prodSizes, setProdSizes] = useState<ProductSizeStock[]>(() =>
    DEFAULT_PRODUCT_SIZES.map((item) => ({ ...item })),
  );
  const [prodDetailsText, setProdDetailsText] = useState('');
  const [extraEnabled, setExtraEnabled] = useState(false);
  const [extraType, setExtraType] = useState<ProductExtraOptionType>('fast_delivery');
  const [extraLabel, setExtraLabel] = useState('');
  const [extraDays, setExtraDays] = useState('2');
  const [extraPrice, setExtraPrice] = useState('15.00');

  const [imageBlocks, setImageBlocks] = useState<BlockImagesMap>(EMPTY_BLOCKS);
  const [coverUrl, setCoverUrl] = useState<string>('');
  const [blockAiOptions, setBlockAiOptions] = useState<BlockOptionsMap>(EMPTY_OPTIONS);
  const [generatingBlocks, setGeneratingBlocks] = useState<Record<BlockKey, boolean>>({
    furb_individual: false,
    furb_group: false,
    studio_gradient: false,
  });
  const [generatingDesc, setGeneratingDesc] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [regeneratingCutoutId, setRegeneratingCutoutId] = useState<string | null>(null);

  // Imagens de referência do produto carregadas automaticamente (até 4) entre gerações neste item
  const [aiRefAssets, setAiRefAssets] = useState<CompressedUploadAsset[]>([]);
  const [aiRefUrls, setAiRefUrls] = useState<string[]>([]);
  const [refDialogOpen, setRefDialogOpen] = useState(false);
  const [pendingGenerateBlock, setPendingGenerateBlock] = useState<BlockKey | null>(null);
  const [previewImage, setPreviewImage] = useState<{
    blockKey: BlockKey;
    blockTitle: string;
    dataUrl: string;
    label: string;
    canAdd: boolean;
  } | null>(null);

  const fileInputRefs = useRef<Record<BlockKey, HTMLInputElement | null>>({
    furb_individual: null,
    furb_group: null,
    studio_gradient: null,
  });

  const [furbReferences, setFurbReferences] = useState<FurbReferenceAsset[]>([]);
  const [uploadingCampusRefs, setUploadingCampusRefs] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchAvailableFurbReferences()
      .then((refs) => {
        if (active) setFurbReferences(refs);
      })
      .catch(() => {
        // Fallback silencioso caso o Storage/API de referências ainda não esteja povoado
      });
    return () => {
      active = false;
    };
  }, []);

  const handleUploadCampusRefs = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingCampusRefs(true);
    try {
      const uploaded = await uploadFurbReferenceFilesToStorage(files);
      const refreshed = await fetchAvailableFurbReferences().catch(() => uploaded);
      setFurbReferences((prev) => (refreshed.length > 0 ? refreshed : [...prev, ...uploaded]));
      notify(`${uploaded.length} foto(s) do campus enviada(s) para admin/ai-ref/.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao enviar fotos do campus.', 'error');
    } finally {
      setUploadingCampusRefs(false);
    }
  };

  const categoryOptions = useMemo(() => {
    const merged = new Set<string>(PRESET_SHOP_CATEGORIES);
    for (const p of products) {
      const cat = p.category?.trim();
      if (cat) merged.add(cat);
    }
    return Array.from(merged);
  }, [products]);

  const effectiveCategory =
    prodCategory === OTHER_CATEGORY_VALUE ? customCategory.trim() : prodCategory.trim();

  const orderedFlatImages = useMemo(() => {
    const all = [
      ...imageBlocks.furb_individual,
      ...imageBlocks.furb_group,
      ...imageBlocks.studio_gradient,
    ];
    const unique = Array.from(new Set(all.filter(Boolean)));
    if (coverUrl && unique.includes(coverUrl)) {
      return [coverUrl, ...unique.filter((u) => u !== coverUrl)];
    }
    return unique;
  }, [coverUrl, imageBlocks]);

  const effectiveCover = orderedFlatImages[0] || '';
  const anyBlockGenerating = Object.values(generatingBlocks).some(Boolean);
  const activeRefItems = useMemo(
    () => [
      ...aiRefUrls.map((url, idx) => ({ kind: 'url' as const, index: idx, preview: url })),
      ...aiRefAssets.map((asset, idx) => ({ kind: 'asset' as const, index: idx, preview: asset.dataUrl })),
    ],
    [aiRefAssets, aiRefUrls],
  );

  const resetForm = () => {
    setEditingId(null);
    setProdName('');
    setProdDesc('');
    setProdPrice('55.00');
    setProdCategory('Camisetas');
    setCustomCategory('');
    setProdSizes(DEFAULT_PRODUCT_SIZES.map((item) => ({ ...item })));
    setProdDetailsText('');
    setExtraEnabled(false);
    setExtraType('fast_delivery');
    setExtraLabel('');
    setExtraDays('2');
    setExtraPrice('15.00');
    setImageBlocks({ furb_individual: [], furb_group: [], studio_gradient: [] });
    setCoverUrl('');
    setBlockAiOptions({ furb_individual: [], furb_group: [], studio_gradient: [] });
    setAiRefAssets([]);
    setAiRefUrls([]);
    setPendingGenerateBlock(null);
    setRefDialogOpen(false);
  };

  const loadForEdit = (product: ShopProduct) => {
    setActiveTab('form');
    const resolved = resolveInitialBlocks(product);
    setEditingId(product.id);
    setProdName(product.name);
    setProdDesc(product.description);
    setProdPrice((product.priceCents / 100).toFixed(2));
    const trimmedCategory = product.category?.trim() || 'Camisetas';
    if (categoryOptions.includes(trimmedCategory)) {
      setProdCategory(trimmedCategory);
      setCustomCategory('');
    } else {
      setProdCategory(OTHER_CATEGORY_VALUE);
      setCustomCategory(trimmedCategory);
    }
    setProdSizes(
      product.sizes.length
        ? product.sizes.map((s) => ({ size: s.size, stock: Number(s.stock) || 0 }))
        : [{ size: 'Único', stock: 0 }],
    );
    setProdDetailsText((product.details || []).join('\n'));
    if (product.extraOption) {
      setExtraEnabled(Boolean(product.extraOption.enabled));
      setExtraType(product.extraOption.type || 'fast_delivery');
      setExtraLabel(product.extraOption.type === 'other' ? product.extraOption.label || '' : '');
      setExtraDays(String(product.extraOption.deliveryDays ?? 2));
      setExtraPrice(((product.extraOption.priceCents || 0) / 100).toFixed(2));
    } else {
      setExtraEnabled(false);
      setExtraType('fast_delivery');
      setExtraLabel('');
      setExtraDays('2');
      setExtraPrice('15.00');
    }
    setImageBlocks(resolved);
    setCoverUrl(product.images[0] || '');
    setBlockAiOptions({ furb_individual: [], furb_group: [], studio_gradient: [] });
    setAiRefAssets([]);
    const loadedRefs = product.aiReferenceImageUrls?.length
      ? product.aiReferenceImageUrls.filter(Boolean).slice(0, 4)
      : product.aiReferenceImageUrl
        ? [product.aiReferenceImageUrl]
        : [];
    setAiRefUrls(loadedRefs);
    setPendingGenerateBlock(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const addImagesToBlock = (blockKey: BlockKey, urls: string[]) => {
    const clean = urls.map((u) => u.trim()).filter(Boolean);
    if (clean.length === 0) return;
    setImageBlocks((prev) => {
      const nextList = Array.from(new Set([...prev[blockKey], ...clean]));
      return { ...prev, [blockKey]: nextList };
    });
    if (!coverUrl && !orderedFlatImages[0]) {
      setCoverUrl(clean[0]);
    }
  };

  const removeImageFromBlock = (blockKey: BlockKey, targetUrl: string) => {
    setImageBlocks((prev) => ({
      ...prev,
      [blockKey]: prev[blockKey].filter((u) => u !== targetUrl),
    }));
    if (coverUrl === targetUrl) {
      setCoverUrl('');
    }
  };

  const handleUploadFilesForBlock = async (blockKey: BlockKey, files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const dataUrls: string[] = [];
      for (const file of Array.from(files).slice(0, 6)) {
        const compressed = await compressImageToInlinePayload(file, 1024);
        dataUrls.push(compressed.dataUrl);
      }
      addImagesToBlock(blockKey, dataUrls);
      notify(`${dataUrls.length} imagem(ns) adicionada(s) ao bloco.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao processar arquivo de imagem.', 'error');
    }
  };

  const runGenerateForBlock = async (
    blockKey: BlockKey,
    overrideAssets?: CompressedUploadAsset[],
  ) => {
    const assetsToUse = overrideAssets || aiRefAssets;
    const storedRefUrls = aiRefUrls.map((u) => u.trim()).filter(Boolean);
    if (assetsToUse.length === 0 && storedRefUrls.length === 0) {
      setPendingGenerateBlock(blockKey);
      setRefDialogOpen(true);
      return;
    }

    setGeneratingBlocks((prev) => ({ ...prev, [blockKey]: true }));
    try {
      const avgLuminance =
        assetsToUse.length > 0
          ? assetsToUse.reduce((acc, a) => acc + a.avgLuminance, 0) / assetsToUse.length
          : 0.35;
      const plans = buildDynamicProductShotPlans({
        productName: prodName.trim() || 'Produto Oficial CAMBLU',
        productDescription: prodDesc.trim(),
        productCategory: effectiveCategory || 'Camisetas',
        avgLuminance,
        selectedShots: [blockKey],
        furbRefs: furbReferences,
      });

      const response = await requestNanoBananaProductImages({
        productName: prodName.trim() || undefined,
        productImages: assetsToUse.length
          ? assetsToUse.slice(0, 4).map((a) => ({ mimeType: a.mimeType, data: a.data }))
          : undefined,
        productImageUrls: storedRefUrls.length ? storedRefUrls.slice(0, 4) : undefined,
        plans,
      });

      setBlockAiOptions((prev) => ({
        ...prev,
        [blockKey]: response.images,
      }));
      notify(`Exemplo gerado para "${BLOCK_SPECS.find((b) => b.key === blockKey)?.title}". Clique na imagem para ampliar ou em + para adicionar.`);
    } catch (err) {
      notify(
        err instanceof Error ? err.message : 'Falha ao gerar opções de imagem com IA.',
        'error',
      );
    } finally {
      setGeneratingBlocks((prev) => ({ ...prev, [blockKey]: false }));
    }
  };

  const handleReferenceFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remainingSlots = Math.max(0, 4 - (aiRefUrls.length + aiRefAssets.length));
    if (remainingSlots === 0) {
      notify('Limite máximo de 4 imagens de referência por produto atingido. Remova uma antes de adicionar outra.', 'info');
      return;
    }
    try {
      const compressedList: CompressedUploadAsset[] = [];
      for (const file of Array.from(files).slice(0, remainingSlots)) {
        compressedList.push(await compressImageToInlinePayload(file, 1024));
      }
      const nextAssets = [...aiRefAssets, ...compressedList].slice(0, 4);
      setAiRefAssets(nextAssets);
      notify(`${compressedList.length} imagem(ns) de referência adicionada(s) (${aiRefUrls.length + nextAssets.length}/4).`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao ler imagem(ns) de referência.', 'error');
    }
  };

  const handleRemoveReferenceItem = (kind: 'url' | 'asset', index: number) => {
    if (kind === 'url') {
      setAiRefUrls((prev) => prev.filter((_, i) => i !== index));
    } else {
      setAiRefAssets((prev) => prev.filter((_, i) => i !== index));
    }
  };

  const handleGenerateDescription = async () => {
    if (!prodName.trim()) {
      notify('Informe o nome do produto antes de gerar a descrição com IA.', 'info');
      return;
    }
    setGeneratingDesc(true);
    try {
      const details = prodDetailsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const fallbackImageUrls = Array.from(
        new Set(
          [
            ...aiRefUrls,
            coverUrl,
            ...Object.values(imageBlocks).flat(),
          ]
            .map((url) => url.trim())
            .filter(Boolean),
        ),
      );
      const res = await requestProductDescriptionWithGemini({
        name: prodName.trim(),
        category: effectiveCategory || 'Camisetas',
        sizes: prodSizes,
        details,
        currentDescription: prodDesc.trim(),
        productImages: aiRefAssets.length
          ? aiRefAssets.slice(0, 4).map((a) => ({ mimeType: a.mimeType, data: a.data }))
          : undefined,
        productImageUrls: fallbackImageUrls.length ? fallbackImageUrls.slice(0, 4) : undefined,
      });
      setProdDesc(res.description);
      notify('Descrição gerada com IA!');
    } catch (err) {
      notify(
        err instanceof Error ? err.message : 'Falha ao gerar descrição com IA.',
        'error',
      );
    } finally {
      setGeneratingDesc(false);
    }
  };

  const handleAddSizeRow = () => {
    setProdSizes((prev) => [...prev, { size: '', stock: 0 }]);
  };

  const handleUpdateSizeRow = (index: number, patch: Partial<ProductSizeStock>) => {
    setProdSizes((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };

  const handleRemoveSizeRow = (index: number) => {
    setProdSizes((prev) => {
      if (prev.length <= 1) {
        return [{ size: '', stock: 0 }];
      }
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prodName.trim()) return;
    if (prodCategory === OTHER_CATEGORY_VALUE && !customCategory.trim()) {
      notify('Digite o nome da nova categoria em "outro - escreva".', 'error');
      return;
    }
    const sizes = prodSizes
      .map((item) => ({
        size: item.size.trim(),
        stock: Math.max(0, Math.floor(Number(item.stock) || 0)),
      }))
      .filter((s) => s.size);

    if (sizes.length === 0) {
      notify('Adicione pelo menos um tamanho e estoque para o produto.', 'error');
      return;
    }

    let resolvedExtraOption: ProductExtraOption | undefined;
    if (extraEnabled) {
      const extraPriceCents = Math.round(Number(extraPrice.replace(',', '.')) * 100);
      const extraDaysNum = Math.floor(Number(extraDays));
      if (extraType === 'other' && !extraLabel.trim()) {
        notify('Informe uma descrição curta para a opção adicional.', 'error');
        return;
      }
      if (!Number.isFinite(extraDaysNum) || extraDaysNum < (extraType === 'fast_delivery' ? 1 : 0)) {
        notify('Informe um prazo em dias válido para a opção adicional.', 'error');
        return;
      }
      if (!Number.isFinite(extraPriceCents) || extraPriceCents <= 0) {
        notify('Informe um preço adicional maior que R$ 0,00.', 'error');
        return;
      }
      resolvedExtraOption = {
        enabled: true,
        type: extraType,
        label: extraType === 'fast_delivery' ? 'Entrega rápida' : extraLabel.trim(),
        deliveryDays: extraDaysNum,
        priceCents: extraPriceCents,
      };
    } else if (editingId) {
      resolvedExtraOption = {
        enabled: false,
        type: extraType,
        label: extraType === 'fast_delivery' ? 'Entrega rápida' : extraLabel.trim() || undefined,
        deliveryDays: Math.max(0, Math.floor(Number(extraDays) || 0)),
        priceCents: Math.max(0, Math.round(Number(extraPrice.replace(',', '.')) * 100) || 0),
      };
    }

    setSavingProduct(true);
    try {
      const priceCents = Math.max(0, Math.round(Number(prodPrice.replace(',', '.')) * 100));

      const details = prodDetailsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

      const existing = editingId ? products.find((p) => p.id === editingId) : undefined;
      const id = existing?.id || `prod-${Date.now().toString(36)}`;

      const persistSlotList = async (slot: BlockKey, urls: string[]) =>
        Promise.all(
          urls.map((u, idx) => persistProductGalleryImage(u, `${id}/${slot}`, idx)),
        );

      const [soloUrls, groupUrls, isolatedUrls, persistedRefUrls] = await Promise.all([
        persistSlotList('furb_individual', imageBlocks.furb_individual),
        persistSlotList('furb_group', imageBlocks.furb_group),
        persistSlotList('studio_gradient', imageBlocks.studio_gradient),
        Promise.all(
          aiRefAssets.map((asset, idx) =>
            persistProductGalleryImage(asset.dataUrl, `${id}/reference`, idx),
          ),
        ).then((uploadedUrls) =>
          Array.from(new Set([...aiRefUrls, ...uploadedUrls].filter(Boolean))).slice(0, 4),
        ),
      ]);

      const persistedBlocks: ShopProductImageBlocks = {
        furb_individual: soloUrls,
        furb_group: groupUrls,
        studio_gradient: isolatedUrls,
      };

      // Mapeia URLs temporárias antigas para as novas URLs persistidas no Storage mantendo a ordem da capa
      const urlUpgradeMap = new Map<string, string>();
      imageBlocks.furb_individual.forEach((orig, i) => {
        if (soloUrls[i]) urlUpgradeMap.set(orig, soloUrls[i]);
      });
      imageBlocks.furb_group.forEach((orig, i) => {
        if (groupUrls[i]) urlUpgradeMap.set(orig, groupUrls[i]);
      });
      imageBlocks.studio_gradient.forEach((orig, i) => {
        if (isolatedUrls[i]) urlUpgradeMap.set(orig, isolatedUrls[i]);
      });

      const resolvedCover = coverUrl ? urlUpgradeMap.get(coverUrl) || coverUrl : '';
      const combined = Array.from(new Set([...soloUrls, ...groupUrls, ...isolatedUrls].filter(Boolean)));
      const finalImages =
        resolvedCover && combined.includes(resolvedCover)
          ? [resolvedCover, ...combined.filter((u) => u !== resolvedCover)]
          : combined;

      // Gera e persiste automaticamente o PNG isolado sem fundo em public/products/<id>/isolated/
      const cutoutSource = isolatedUrls[0] || persistedRefUrls[0] || finalImages[0] || '';
      const prevCutoutSource =
        existing?.imageBlocks?.studio_gradient?.[0] ||
        existing?.aiReferenceImageUrls?.[0] ||
        existing?.images?.[0] ||
        '';
      let resolvedIsolatedImageUrl = existing?.isolatedImageUrl || '';
      let generatedNewCutout = false;
      if (cutoutSource && (!resolvedIsolatedImageUrl || cutoutSource !== prevCutoutSource)) {
        const persistedCutout = await generateAndPersistIsolatedProductPng(cutoutSource, id);
        if (persistedCutout) {
          resolvedIsolatedImageUrl = persistedCutout;
          generatedNewCutout = true;
        }
      }

      const product: ShopProduct = {
        ...(existing || {}),
        id,
        slug: existing?.slug || `${slugifyProductName(prodName.trim())}-${id.slice(-4)}`,
        name: prodName.trim(),
        description: prodDesc.trim() || 'Produto oficial CAMBLU.',
        priceCents,
        images: finalImages,
        isolatedImageUrl: resolvedIsolatedImageUrl || undefined,
        imageBlocks: persistedBlocks,
        aiReferenceImageUrl: persistedRefUrls[0] || undefined,
        aiReferenceImageUrls: persistedRefUrls.length ? persistedRefUrls : undefined,
        details: details.length ? details : undefined,
        category: effectiveCategory || 'Camisetas',
        sizes,
        extraOption: resolvedExtraOption,
        active: existing ? existing.active : true,
        createdAt: existing?.createdAt || new Date().toISOString(),
      };

      await saveProduct(product);
      resetForm();
      setActiveTab('catalog');
      notify(
        existing
          ? generatedNewCutout
            ? 'Produto atualizado com PNG isolado sem fundo salvo no Storage!'
            : 'Produto atualizado no catálogo!'
          : generatedNewCutout
            ? 'Produto publicado com PNG isolado sem fundo salvo no Storage!'
            : 'Produto publicado na Lojinha!',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao salvar imagens/produto.', 'error');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleToggleActive = async (product: ShopProduct) => {
    await saveProduct({ ...product, active: !product.active });
    notify(product.active ? `"${product.name}" pausado no catálogo.` : `"${product.name}" reativado na Lojinha!`);
  };

  const handleRegenerateIsolatedPng = async (product: ShopProduct) => {
    const sourceUrl =
      product.imageBlocks?.studio_gradient?.[0] ||
      product.aiReferenceImageUrls?.[0] ||
      product.aiReferenceImageUrl ||
      product.images?.[0] ||
      '';
    if (!sourceUrl) {
      notify('Este produto ainda não possui imagem para gerar o PNG isolado.', 'info');
      return;
    }

    setRegeneratingCutoutId(product.id);
    try {
      const cutoutUrl = await generateAndPersistIsolatedProductPng(sourceUrl, product.id);
      if (!cutoutUrl) {
        notify(
          'Não foi possível isolar automaticamente o fundo desta imagem (use uma foto de estúdio/fundo uniforme).',
          'info',
        );
        return;
      }
      await saveProduct({ ...product, isolatedImageUrl: cutoutUrl });
      notify(`PNG isolado de "${product.name}" salvo no Storage!`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao regerar PNG isolado.', 'error');
    } finally {
      setRegeneratingCutoutId(null);
    }
  };

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.75rem' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: '1rem' }}>
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <h1>Produtos da Lojinha</h1>
        </div>

        <div
          role="tablist"
          aria-label="Seções de produtos da Lojinha"
          className="m3-segmented-track"
          style={
            {
              '--seg-count': 2,
              '--seg-index': activeTab === 'catalog' ? 0 : 1,
            } as CSSProperties
          }
        >
          <span className="m3-segmented-pill" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            id="tab-shop-catalog"
            className="m3-segmented-tab"
            aria-selected={activeTab === 'catalog'}
            onClick={() => setActiveTab('catalog')}
          >
            <Icon name="inventory_2" size={18} />
            <span>Catálogo ({products.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-shop-form"
            className="m3-segmented-tab"
            aria-selected={activeTab === 'form'}
            onClick={() => setActiveTab('form')}
          >
            <Icon name={editingId ? 'edit' : 'add_business'} size={18} />
            <span>{editingId ? 'Editar Produto' : 'Novo Produto'}</span>
          </button>
        </div>
      </header>

      <div
        role="tabpanel"
        aria-labelledby="tab-shop-form"
        hidden={activeTab !== 'form'}
      >
        <form onSubmit={handleSaveProduct} className="m3-card" style={{ display: 'grid', gap: '1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <h2>{editingId ? 'Editar Produto Selecionado' : 'Cadastrar Novo Produto'}</h2>
          {editingId && (
            <button type="button" className="m3-btn m3-btn--outlined" onClick={resetForm}>
              Cancelar edição
            </button>
          )}
        </div>

        <div className="grid-two">
          <div className="m3-field">
            <label htmlFor="p-name">Nome do produto</label>
            <input id="p-name" className="m3-input" required value={prodName} onChange={(e) => setProdName(e.target.value)} />
          </div>
          <div className="m3-field">
            <label htmlFor="p-cat">Categoria</label>
            <select
              id="p-cat"
              className="m3-select"
              value={prodCategory}
              onChange={(e) => setProdCategory(e.target.value)}
            >
              {categoryOptions.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
              <option value={OTHER_CATEGORY_VALUE}>outro - escreva</option>
            </select>
          </div>
        </div>

        {prodCategory === OTHER_CATEGORY_VALUE && (
          <div className="m3-field m3-motion-panel">
            <label htmlFor="p-cat-custom">Nova categoria</label>
            <input
              id="p-cat-custom"
              className="m3-input"
              required
              placeholder="Escreva o nome da categoria..."
              value={customCategory}
              onChange={(e) => setCustomCategory(e.target.value)}
            />
          </div>
        )}

        <div className="m3-field" style={{ maxInlineSize: '360px' }}>
          <label htmlFor="p-price">Valor de venda (R$)</label>
          <input id="p-price" className="m3-input" value={prodPrice} onChange={(e) => setProdPrice(e.target.value)} />
        </div>

        <section aria-label="Opção adicional paga" style={{ display: 'grid', gap: '0.75rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.65rem' }}>
            <div>
              <label htmlFor="p-extra-toggle" style={{ fontWeight: 600, display: 'block' }}>
                Opção para pagar a mais no produto
              </label>
              <span className="text-muted" style={{ fontSize: '0.84rem' }}>
                Permite que o comprador escolha um adicional opcional (ex.: entrega rápida ou outro).
              </span>
            </div>
            <label
              htmlFor="p-extra-toggle"
              className="m3-chip"
              aria-pressed={extraEnabled}
              style={{ cursor: 'pointer', userSelect: 'none' }}
            >
              <input
                id="p-extra-toggle"
                type="checkbox"
                checked={extraEnabled}
                onChange={(e) => setExtraEnabled(e.target.checked)}
                style={{ accentColor: '#3b82f7', inlineSize: '1rem', blockSize: '1rem' }}
              />
              <span>{extraEnabled ? 'Ativada' : 'Ativar opção'}</span>
            </label>
          </div>

          {extraEnabled && (
            <div className="m3-surface-soft m3-motion-panel" style={{ display: 'grid', gap: '0.9rem', padding: '0.95rem' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }} role="group" aria-label="Tipo de opção adicional">
                <button
                  type="button"
                  className="m3-chip"
                  aria-pressed={extraType === 'fast_delivery'}
                  onClick={() => setExtraType('fast_delivery')}
                >
                  <FullDeliveryIcon height={13} />
                  <span>Entrega rápida</span>
                </button>
                <button
                  type="button"
                  className="m3-chip"
                  aria-pressed={extraType === 'other'}
                  onClick={() => setExtraType('other')}
                >
                  <Icon name="tune" size={16} />
                  <span>Outro</span>
                </button>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: extraType === 'other' ? 'repeat(auto-fit, minmax(170px, 1fr))' : 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '0.75rem',
                }}
              >
                {extraType === 'other' && (
                  <div className="m3-field" style={{ margin: 0 }}>
                    <label htmlFor="p-extra-label">Descrição curta</label>
                    <input
                      id="p-extra-label"
                      className="m3-input"
                      required
                      maxLength={60}
                      placeholder="Ex.: Personalização com nome"
                      value={extraLabel}
                      onChange={(e) => setExtraLabel(e.target.value)}
                    />
                  </div>
                )}

                <div className="m3-field" style={{ margin: 0 }}>
                  <label htmlFor="p-extra-days">Prazo (em dias)</label>
                  <input
                    id="p-extra-days"
                    type="number"
                    min={extraType === 'fast_delivery' ? 1 : 0}
                    step={1}
                    className="m3-input"
                    required
                    value={extraDays}
                    onChange={(e) => setExtraDays(e.target.value)}
                  />
                </div>

                <div className="m3-field" style={{ margin: 0 }}>
                  <label htmlFor="p-extra-price">Preço adicional (R$)</label>
                  <input
                    id="p-extra-price"
                    className="m3-input"
                    required
                    placeholder="15.00"
                    value={extraPrice}
                    onChange={(e) => setExtraPrice(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}
        </section>

        <section aria-label="Tamanhos e estoque" style={{ display: 'grid', gap: '0.75rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <label style={{ fontWeight: 600 }}>Tamanhos e estoque</label>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              style={{ minBlockSize: '36px', padding: '0.35rem 0.85rem', fontSize: '0.84rem' }}
              onClick={handleAddSizeRow}
            >
              <Icon name="add" />
              Adicionar tamanho
            </button>
          </div>

          <div className="m3-surface-soft" style={{ display: 'grid', gap: '0.65rem', padding: '0.85rem' }}>
            {prodSizes.map((row, index) => (
              <div
                key={`size-row-${index}`}
                className="m3-motion-panel"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(120px, 1.4fr) minmax(90px, 0.8fr) auto',
                  gap: '0.6rem',
                  alignItems: 'end',
                }}
              >
                <div className="m3-field" style={{ margin: 0 }}>
                  <label htmlFor={`p-size-name-${index}`}>Tamanho</label>
                  <input
                    id={`p-size-name-${index}`}
                    className="m3-input"
                    list="camblu-size-suggestions"
                    required
                    placeholder="Ex.: P, M, G, Único"
                    value={row.size}
                    onChange={(e) => handleUpdateSizeRow(index, { size: e.target.value })}
                  />
                </div>
                <div className="m3-field" style={{ margin: 0 }}>
                  <label htmlFor={`p-size-stock-${index}`}>Estoque</label>
                  <input
                    id={`p-size-stock-${index}`}
                    type="number"
                    min={0}
                    step={1}
                    className="m3-input"
                    required
                    value={Number.isFinite(row.stock) ? row.stock : 0}
                    onChange={(e) =>
                      handleUpdateSizeRow(index, {
                        stock: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                      })
                    }
                  />
                </div>
                <button
                  type="button"
                  className="m3-btn m3-btn--outlined"
                  aria-label={`Remover tamanho ${row.size || index + 1}`}
                  title="Remover tamanho"
                  style={{ minBlockSize: '42px', padding: '0.35rem 0.65rem' }}
                  onClick={() => handleRemoveSizeRow(index)}
                >
                  <Icon name="delete" />
                </button>
              </div>
            ))}
          </div>

          <datalist id="camblu-size-suggestions">
            {SIZE_SUGGESTIONS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </section>

        {/* Sessão Galeria do produto com 3 blocos */}
        <section aria-label="Galeria do produto" style={{ display: 'grid', gap: '0.9rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
            <h3 style={{ margin: 0 }}>Galeria do produto</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
              {activeRefItems.map((item, idx) => (
                <img
                  key={`${item.kind}-${item.index}`}
                  src={item.preview}
                  alt={`Referência ${idx + 1} do produto`}
                  style={{
                    inlineSize: '34px',
                    blockSize: '34px',
                    objectFit: 'cover',
                    borderRadius: 'var(--md-sys-shape-corner-sm)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                />
              ))}
              {activeRefItems.length > 0 && (
                <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                  {activeRefItems.length}/4 referência(s) ativa(s)
                </span>
              )}
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                style={{ minBlockSize: '32px', padding: '0.2rem 0.65rem', fontSize: '0.78rem' }}
                onClick={() => {
                  setPendingGenerateBlock(null);
                  setRefDialogOpen(true);
                }}
              >
                {activeRefItems.length > 0 ? 'Gerenciar referências' : 'Adicionar referências'}
              </button>
            </div>
          </div>

          <div className="gallery-blocks-grid">
            {BLOCK_SPECS.map((block) => {
              const blockUrls = imageBlocks[block.key];
              const aiOptions = blockAiOptions[block.key];
              const isBusy = generatingBlocks[block.key];

              return (
                <article key={block.key} className="gallery-block-card">
                  <div style={{ display: 'grid', gap: '0.6rem', justifyItems: 'start' }}>
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.95rem' }}>{block.title}</strong>
                      <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                        {blockUrls.length} imagem(ns)
                      </span>
                    </div>

                    <input
                      ref={(el) => {
                        fileInputRefs.current[block.key] = el;
                      }}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, overflow: 'hidden' }}
                      onChange={(e) => {
                        void handleUploadFilesForBlock(block.key, e.target.files);
                        e.currentTarget.value = '';
                      }}
                    />

                    <M3SplitButton
                      primaryLabel={isBusy ? 'Gerando...' : 'Gerar'}
                      primaryIcon="auto_awesome"
                      loading={isBusy}
                      disabled={savingProduct}
                      onPrimaryClick={() => {
                        void runGenerateForBlock(block.key);
                      }}
                      onTrailingClick={() => fileInputRefs.current[block.key]?.click()}
                      trailingIcon="upload"
                      trailingAriaLabel={`Fazer upload de imagens para ${block.title}`}
                    />
                  </div>

                  {blockUrls.length > 0 && (
                    <div className="gallery-block-thumbs">
                      {blockUrls.map((url, idx) => {
                        const isCover = url === effectiveCover;
                        return (
                          <div key={`${block.key}-${idx}-${url.slice(0, 32)}`} className="gallery-thumb-card">
                            <button
                              type="button"
                              className="gallery-ai-zoom-trigger"
                              aria-label={`Ampliar ${block.title} — foto ${idx + 1}`}
                              onClick={() =>
                                setPreviewImage({
                                  blockKey: block.key,
                                  blockTitle: block.title,
                                  dataUrl: url,
                                  label: `${block.title} — foto ${idx + 1}`,
                                  canAdd: false,
                                })
                              }
                            >
                              <img src={url} alt={`${block.title} — foto ${idx + 1}`} />
                            </button>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.2rem' }}>
                              {isCover ? (
                                <span className="m3-badge m3-badge--blue" style={{ fontSize: '0.68rem', padding: '0.12rem 0.45rem' }}>
                                  Capa
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="m3-btn m3-btn--outlined"
                                  style={{ minBlockSize: '26px', padding: '0.1rem 0.4rem', fontSize: '0.7rem' }}
                                  onClick={() => setCoverUrl(url)}
                                >
                                  Capa
                                </button>
                              )}
                              <button
                                type="button"
                                className="m3-icon-btn"
                                style={{ inlineSize: '28px', blockSize: '28px' }}
                                aria-label={`Remover foto ${idx + 1} de ${block.title}`}
                                onClick={() => removeImageFromBlock(block.key, url)}
                              >
                                <Icon name="delete" size={15} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {aiOptions.length > 0 && (
                    <div className="gallery-ai-options-panel">
                      <span className="m3-label-small text-muted">
                        Exemplo gerado (clique para ampliar)
                      </span>
                      <div className="gallery-ai-options-grid">
                        {aiOptions.map((opt) => {
                          const added = blockUrls.includes(opt.dataUrl);
                          return (
                            <div key={opt.id} className="gallery-ai-option-item">
                              <button
                                type="button"
                                className="gallery-ai-zoom-trigger"
                                aria-label={`Ampliar imagem gerada: ${opt.label}`}
                                title="Clique para ampliar"
                                onClick={() =>
                                  setPreviewImage({
                                    blockKey: block.key,
                                    blockTitle: block.title,
                                    dataUrl: opt.dataUrl,
                                    label: opt.label,
                                    canAdd: !added,
                                  })
                                }
                              >
                                <img src={opt.dataUrl} alt={opt.label} />
                                <span className="gallery-ai-zoom-hint" aria-hidden="true">
                                  <Icon name="zoom_in" size={15} />
                                </span>
                              </button>
                              <button
                                type="button"
                                className="gallery-ai-add-btn"
                                data-added={added ? 'true' : 'false'}
                                aria-label={added ? 'Adicionada à galeria' : 'Adicionar opção à galeria'}
                                title={added ? 'Adicionada à galeria' : 'Adicionar à galeria'}
                                onClick={() => {
                                  if (!added) {
                                    addImagesToBlock(block.key, [opt.dataUrl]);
                                  }
                                }}
                              >
                                <Icon name={added ? 'check' : 'add'} size={18} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        <div className="m3-field">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <label htmlFor="p-desc" style={{ margin: 0 }}>Descrição</label>
            <button
              type="button"
              className="m3-btn m3-btn--blue"
              style={{ minBlockSize: '36px', padding: '0.35rem 0.85rem', fontSize: '0.84rem' }}
              disabled={generatingDesc || savingProduct}
              onClick={handleGenerateDescription}
            >
              <Icon name="auto_awesome" size={16} />
              <span>{generatingDesc ? 'Gerando descrição...' : 'Gerar descrição'}</span>
            </button>
          </div>
          <textarea id="p-desc" className="m3-textarea" value={prodDesc} onChange={(e) => setProdDesc(e.target.value)} />
        </div>
        <div className="m3-field">
          <label htmlFor="p-details">Especificações para "Mais detalhes" (uma por linha, opcional)</label>
          <textarea id="p-details" className="m3-textarea" style={{ minBlockSize: '5rem' }} value={prodDetailsText} onChange={(e) => setProdDetailsText(e.target.value)} />
        </div>
        <button
          type="submit"
          className="m3-btn m3-btn--filled"
          style={{ justifySelf: 'start' }}
          disabled={savingProduct || anyBlockGenerating}
        >
          <Icon name={editingId ? 'save' : 'add_business'} size={18} />
          <span>
            {savingProduct
              ? 'Salvando imagens e produto...'
              : editingId
                ? 'Salvar Alterações'
                : 'Adicionar Produto'}
          </span>
        </button>
      </form>
      </div>

      <M3Dialog
        open={refDialogOpen}
        onClose={() => {
          setRefDialogOpen(false);
          setPendingGenerateBlock(null);
        }}
        title="Imagens de referência do produto (até 4)"
      >
        <div className="m3-motion-panel" style={{ display: 'grid', gap: '1rem' }}>
          <p className="text-muted" style={{ margin: 0 }}>
            Envie uma ou mais fotos reais deste produto (frente, costas, detalhes) para servir de base ao modelo. Elas ficam salvas e são carregadas automaticamente em todas as gerações deste item.
          </p>

          {activeRefItems.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
              {activeRefItems.map((item, idx) => (
                <div key={`ref-dlg-${item.kind}-${item.index}`} className="gallery-thumb-card" style={{ inlineSize: '92px' }}>
                  <img src={item.preview} alt={`Referência ${idx + 1}`} />
                  <button
                    type="button"
                    className="m3-icon-btn"
                    style={{ inlineSize: '28px', blockSize: '28px', justifySelf: 'end' }}
                    aria-label={`Remover referência ${idx + 1}`}
                    onClick={() => handleRemoveReferenceItem(item.kind, item.index)}
                  >
                    <Icon name="delete" size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="m3-field">
            <label htmlFor="p-ai-ref-upload">Adicionar imagens de referência (PNG, JPG ou WebP — máx. 4)</label>
            <input
              id="p-ai-ref-upload"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              disabled={activeRefItems.length >= 4}
              onChange={(e) => {
                void handleReferenceFilesSelected(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </div>

          <div
            className="m3-surface-soft"
            style={{ padding: '0.8rem 0.95rem', display: 'grid', gap: '0.55rem' }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
              <strong style={{ fontSize: '0.86rem' }}>Cenários FURB privados (`admin/ai-ref/`)</strong>
              <span className="m3-badge m3-badge--blue" style={{ fontSize: '0.72rem' }}>
                {furbReferences.length} arquivo(s) no Storage
              </span>
            </div>
            <label htmlFor="p-campus-ref-upload" className="text-muted" style={{ fontSize: '0.8rem' }}>
              Envie novas fotos do campus diretamente para o Storage privado da administração:
            </label>
            <input
              id="p-campus-ref-upload"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              disabled={uploadingCampusRefs}
              onChange={(e) => {
                void handleUploadCampusRefs(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              onClick={() => {
                setRefDialogOpen(false);
                setPendingGenerateBlock(null);
              }}
            >
              Fechar
            </button>
            {pendingGenerateBlock && activeRefItems.length > 0 && (
              <button
                type="button"
                className="m3-btn m3-btn--blue"
                onClick={() => {
                  const target = pendingGenerateBlock;
                  setPendingGenerateBlock(null);
                  setRefDialogOpen(false);
                  void runGenerateForBlock(target);
                }}
              >
                <Icon name="auto_awesome" size={18} />
                <span>Gerar imagem agora</span>
              </button>
            )}
          </div>
        </div>
      </M3Dialog>

      <M3Dialog
        open={Boolean(previewImage)}
        onClose={() => setPreviewImage(null)}
        wide
        title={previewImage ? `${previewImage.blockTitle} · ${previewImage.label}` : 'Visualizar imagem'}
      >
        {previewImage && (
          <div className="m3-motion-panel" style={{ display: 'grid', gap: '1rem', justifyItems: 'center' }}>
            <img
              src={previewImage.dataUrl}
              alt={previewImage.label}
              style={{
                maxInlineSize: '100%',
                maxBlockSize: '68vh',
                objectFit: 'contain',
                borderRadius: 'var(--md-sys-shape-corner-md)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end', inlineSize: '100%' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                onClick={() => setPreviewImage(null)}
              >
                Fechar
              </button>
              {previewImage.canAdd && (
                <button
                  type="button"
                  className="m3-btn m3-btn--blue"
                  onClick={() => {
                    addImagesToBlock(previewImage.blockKey, [previewImage.dataUrl]);
                    setPreviewImage(null);
                    notify(`Imagem adicionada ao bloco "${previewImage.blockTitle}".`);
                  }}
                >
                  <Icon name="add" size={18} />
                  <span>Adicionar à galeria</span>
                </button>
              )}
            </div>
          </div>
        )}
      </M3Dialog>

      <div
        role="tabpanel"
        aria-labelledby="tab-shop-catalog"
        hidden={activeTab !== 'catalog'}
      >
        <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
            <h2>Catálogo Cadastrado ({products.length})</h2>
            <button
              type="button"
              className="m3-btn m3-btn--blue"
              style={{ minBlockSize: '38px' }}
              onClick={() => {
                resetForm();
                setActiveTab('form');
              }}
            >
              <Icon name="add_business" size={18} />
              <span>Cadastrar Novo Produto</span>
            </button>
          </div>
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          {products.map((product) => {
            const stock = product.sizes.reduce((acc, s) => acc + s.stock, 0);
            return (
              <div
                key={product.id}
                className="m3-card m3-card--tonal"
                style={{
                  padding: '0.95rem 1.1rem',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.85rem',
                }}
              >
                <div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBlockEnd: '0.25rem' }}>
                    <span className={`m3-badge ${product.active ? 'm3-badge--success' : 'm3-badge--gold'}`}>
                      {product.active ? 'Ativo' : 'Pausado'}
                    </span>
                    <span className="m3-badge">{product.category}</span>
                    {product.images.length > 0 && (
                      <span className="m3-badge m3-badge--blue">{product.images.length} foto(s)</span>
                    )}
                    {product.isolatedImageUrl && (
                      <span className="m3-badge m3-badge--success">PNG isolado</span>
                    )}
                    {product.extraOption?.enabled && (
                      <span className="m3-badge m3-badge--success" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                        {product.extraOption.type === 'fast_delivery' && <FullDeliveryIcon height={11} />}
                        <span>
                          +{formatBrlFromCents(product.extraOption.priceCents)} ({product.extraOption.deliveryDays}d)
                        </span>
                      </span>
                    )}
                  </div>
                  <strong style={{ display: 'block' }}>{product.name}</strong>
                  <span className="text-muted" style={{ fontSize: '0.85rem' }}>
                    {formatBrlFromCents(product.priceCents)} · {stock} un em {product.sizes.length} tamanho(s)
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  <Link
                    to={`/lojinha/${getProductSlug(product)}`}
                    className="m3-btn m3-btn--outlined"
                    style={{ minBlockSize: '38px' }}
                  >
                    <Icon name="open_in_new" size={16} />
                    <span>Ver</span>
                  </Link>
                  <button
                    type="button"
                    className="m3-btn m3-btn--tonal"
                    style={{ minBlockSize: '38px' }}
                    disabled={regeneratingCutoutId === product.id}
                    onClick={() => void handleRegenerateIsolatedPng(product)}
                  >
                    <Icon name="auto_fix_high" size={16} />
                    <span>
                      {regeneratingCutoutId === product.id ? 'Gerando PNG...' : 'Regerar PNG isolado'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="m3-btn m3-btn--blue"
                    style={{ minBlockSize: '38px' }}
                    onClick={() => loadForEdit(product)}
                  >
                    <Icon name="edit" size={16} />
                    <span>Editar</span>
                  </button>
                  <button
                    type="button"
                    className="m3-btn m3-btn--outlined"
                    style={{ minBlockSize: '38px' }}
                    onClick={() => handleToggleActive(product)}
                  >
                    <Icon name={product.active ? 'pause_circle' : 'play_circle'} size={16} />
                    <span>{product.active ? 'Pausar' : 'Reativar'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </article>
      </div>
    </div>
  );
}
