import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { fetchPrivateCertificateAssetBlob } from '../lib/certificateAssets';
import type { CertificateRecord } from '../types/domain';

interface ImportedCertificatePreviewProps {
  cert: CertificateRecord;
}

export function ImportedCertificatePreview({ cert }: ImportedCertificatePreviewProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!cert.previewStoragePath) {
      setObjectUrl(null);
      setImgLoaded(false);
      setFailed(true);
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;
    setObjectUrl(null);
    setImgLoaded(false);
    setFailed(false);

    fetchPrivateCertificateAssetBlob(cert.id, 'preview', controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(true);
      });

    return () => {
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [cert.id, cert.previewStoragePath]);

  return (
    <div
      className="cert-preview-frame"
      aria-label={`Pré-visualização do certificado ${cert.code}`}
    >
      {!imgLoaded && !failed && (
        <div className="cert-preview-skeleton" aria-busy="true">
          <span>Carregando prévia do certificado...</span>
        </div>
      )}

      {objectUrl && !failed && (
        <img
          src={objectUrl}
          alt={`Certificado ${cert.eventTitle} — ${cert.ownerName}`}
          className="cert-preview-img"
          data-loaded={imgLoaded ? 'true' : 'false'}
          onLoad={() => setImgLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}

      {failed && (
        <div className="cert-preview-fallback">
          <Icon name="picture_as_pdf" size={34} />
          <span>Certificado PDF original disponível para download.</span>
        </div>
      )}
    </div>
  );
}
