import { describe, expect, it } from 'vitest';
import { DEFAULT_CERTIFICATE_TEMPLATE, doesCertificateBelongToProfile } from '../certificateRenderer';

describe('certificateRenderer template defaults & ownership isolation', () => {
  it('defines normalized coordinate percentages within 0..100 bounds', () => {
    const { fields } = DEFAULT_CERTIFICATE_TEMPLATE;
    for (const pos of [fields.name, fields.cpf, fields.hours, fields.code]) {
      expect(pos.xPercent).toBeGreaterThanOrEqual(0);
      expect(pos.xPercent).toBeLessThanOrEqual(100);
      expect(pos.yPercent).toBeGreaterThanOrEqual(0);
      expect(pos.yPercent).toBeLessThanOrEqual(100);
      expect(pos.fontSizePt).toBeGreaterThan(8);
    }
    expect(fields.qr?.sizePercent).toBeGreaterThan(0);
  });

  it('prevents certificates of other users from appearing in Marina profile even if CPF overlaps', () => {
    const marina = {
      uid: 'demo-student-1',
      cpf: '52998224725',
      email: 'marina.demo@furb.br',
    };

    const marinasEventCert = {
      ownerUid: 'demo-student-1',
      ownerCpf: '52998224725',
      certificateKind: 'event' as const,
    };
    const marinasGestaoCert = {
      ownerUid: 'pending-email:marina.demo@furb.br',
      ownerCpf: '',
      ownerEmail: 'marina.demo@furb.br',
      certificateKind: 'gestao' as const,
    };
    const andreGestaoCertWithCollidingCpf = {
      ownerUid: 'camblu-admin-demo',
      ownerCpf: '52998224725',
      ownerEmail: 'camblufurb@gmail.com',
      certificateKind: 'gestao' as const,
    };
    const lucasEventCert = {
      ownerUid: 'demo-student-2',
      ownerCpf: '39053344705',
      ownerEmail: 'lucas.demo@furb.br',
      certificateKind: 'event' as const,
    };
    const marinasPendingCpfEventCert = {
      ownerUid: 'pending-cpf:52998224725',
      ownerCpf: '52998224725',
      certificateKind: 'event' as const,
    };
    const otherUserPendingCpfEventCert = {
      ownerUid: 'pending-cpf:39053344705',
      ownerCpf: '39053344705',
      certificateKind: 'event' as const,
    };

    expect(doesCertificateBelongToProfile(marinasEventCert, marina)).toBe(true);
    expect(doesCertificateBelongToProfile(marinasGestaoCert, marina)).toBe(true);
    expect(doesCertificateBelongToProfile(marinasPendingCpfEventCert, marina)).toBe(true);
    expect(doesCertificateBelongToProfile(otherUserPendingCpfEventCert, marina)).toBe(false);
    expect(doesCertificateBelongToProfile(andreGestaoCertWithCollidingCpf, marina)).toBe(false);
    expect(doesCertificateBelongToProfile(lucasEventCert, marina)).toBe(false);
  });
});
