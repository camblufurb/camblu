import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as fbSignOut, type User } from 'firebase/auth';
import { deleteField, doc, getDoc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { ADMIN_EMAIL, API_BASE_URL, auth, db, getAuthHeaders, googleProvider, isFirebaseConfigured, isProductionHostname, storage } from '../lib/firebase';
import { clearMulherUnlockToken } from '../lib/demandsService';
import { readDemoDirectors } from '../lib/directorsService';
import { readEphemeralValue, removeEphemeralValue, writeEphemeralValue } from '../lib/ephemeralStore';
import { logError, logInfo, logWarn } from '../lib/logger';
import { stripUndefinedDeep } from '../lib/objectUtils';
import { resolveSemesterWindow } from '../lib/memberCard';
import { addMonthsClamped, digitsOnly, isValidCpf } from '../lib/validators';
import type { MembershipCycle, MembershipTier, TShirtSize, UserAffiliation, UserProfile } from '../types/domain';

const DEMO_USER_STORAGE = 'camblu.demo.user';
const DEMO_REGISTRY_STORAGE = 'camblu.demo.userRegistry';
const DEMO_AVATAR_URL = '/demo-google-avatar.svg';
const ENROLLMENT_PDF_MAX_BYTES = 10 * 1024 * 1024;
const DEMO_PDF_MAX_BYTES = 2 * 1024 * 1024;

export interface ProfileInput {
  name: string;
  cpf: string;
  phone: string;
  affiliation: UserAffiliation;
  turma?: string;
  isCalouro: boolean;
  tshirtSize?: TShirtSize;
  enrollmentSummaryUrl?: string | null;
  enrollmentSummaryFileName?: string | null;
  enrollmentSummaryUploadedAt?: string | null;
}

export interface EnrollmentUploadResult {
  url: string;
  fileName: string;
  uploadedAt: string;
}

export interface EnrollmentVerifyResult {
  verified: boolean;
  semester: string;
  validUntil: string | null;
  verifiedAt: string;
  reason: string;
}

interface AuthContextValue {
  profile: UserProfile | null;
  loading: boolean;
  isAdmin: boolean;
  isPrimaryAdmin: boolean;
  canAccessCambluMulher: boolean;
  isDemoMode: boolean;
  signInWithGoogle: (demoRole?: 'student' | 'admin') => Promise<void>;
  signOut: () => Promise<void>;
  saveProfile: (input: ProfileInput) => Promise<{
    claimedCertificatesCount?: number;
    profileCompleted?: boolean;
    missingFields?: string[];
  }>;
  uploadEnrollmentSummaryPdf: (file: File) => Promise<EnrollmentUploadResult>;
  verifyEnrollmentSummary: () => Promise<EnrollmentVerifyResult>;
  removeEnrollmentSummaryPdf: () => Promise<void>;
  updateMembershipLocal: (tier: MembershipTier, cycle: MembershipCycle, priceCents?: number | null) => Promise<void>;
  cancelClubMembership: () => Promise<void>;
  findDemoUserByCpf: (cpf: string) => UserProfile | null;
  allDemoUsers: UserProfile[];
}

const AuthContext = createContext<AuthContextValue | null>(null);

const INITIAL_DEMO_REGISTRY: UserProfile[] = [
  {
    uid: 'demo-student-1',
    name: 'Marina Souza',
    email: 'marina.demo@furb.br',
    photoURL: DEMO_AVATAR_URL,
    cpf: '52998224725',
    phone: '47999887766',
    affiliation: 'FURB',
    turma: '63',
    isCalouro: true,
    tshirtSize: 'M',
    membershipTier: 'raro',
    membershipCycle: 'semestral',
    membershipActive: true,
    membershipValidUntil: '2027-03-01T00:00:00.000Z',
    role: 'student',
    profileCompleted: true,
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
  },
  {
    uid: 'demo-student-2',
    name: 'Lucas Pereira',
    email: 'lucas.demo@furb.br',
    photoURL: DEMO_AVATAR_URL,
    cpf: '39053344705',
    phone: '47991112233',
    affiliation: 'FURB',
    turma: '61',
    isCalouro: false,
    membershipTier: 'lendario',
    membershipCycle: 'mensal',
    membershipActive: true,
    membershipValidUntil: '2026-12-30T00:00:00.000Z',
    role: 'student',
    profileCompleted: true,
    createdAt: '2026-06-15T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
  },
  {
    uid: 'demo-student-3',
    name: 'Camila Zimmermann',
    email: 'camila.z@furb.br',
    photoURL: DEMO_AVATAR_URL,
    cpf: '61428910032',
    phone: '47992345678',
    affiliation: 'FURB',
    turma: '60',
    isCalouro: false,
    membershipTier: 'epico',
    membershipCycle: 'mensal',
    membershipActive: true,
    membershipValidUntil: '2026-12-20T00:00:00.000Z',
    role: 'student',
    profileCompleted: true,
    createdAt: '2026-07-10T10:00:00.000Z',
    updatedAt: '2026-11-02T10:00:00.000Z',
  },
  {
    uid: 'demo-student-4',
    name: 'Gabriel Tavares',
    email: 'gabriel.t@furb.br',
    photoURL: DEMO_AVATAR_URL,
    cpf: '47829130019',
    phone: '47993456789',
    affiliation: 'FURB',
    turma: '63',
    isCalouro: true,
    tshirtSize: 'G',
    membershipTier: 'comum',
    membershipCycle: 'semestral',
    membershipActive: true,
    membershipValidUntil: '2027-02-28T00:00:00.000Z',
    role: 'student',
    profileCompleted: true,
    createdAt: '2026-08-05T10:00:00.000Z',
    updatedAt: '2026-10-15T10:00:00.000Z',
  },
  {
    uid: 'demo-student-5',
    name: 'Beatriz Kretzer',
    email: 'beatriz.k@furb.br',
    photoURL: DEMO_AVATAR_URL,
    cpf: '88234150021',
    phone: '47994567890',
    affiliation: 'FURB',
    turma: '62',
    isCalouro: false,
    membershipTier: 'none',
    membershipActive: false,
    membershipValidUntil: null,
    role: 'student',
    profileCompleted: true,
    createdAt: '2026-09-12T10:00:00.000Z',
    updatedAt: '2026-10-20T10:00:00.000Z',
  },
];

function withDemoAvatar(user: UserProfile): UserProfile {
  return user.photoURL ? user : { ...user, photoURL: DEMO_AVATAR_URL };
}

function readRegistry(): UserProfile[] {
  try {
    const raw = readEphemeralValue<UserProfile[]>(DEMO_REGISTRY_STORAGE);
    if (!Array.isArray(raw)) return INITIAL_DEMO_REGISTRY;
    const saved = raw.map((u) => {
      const withAvatar = withDemoAvatar(u);
      if (withAvatar.uid === 'camblu-admin-demo' && withAvatar.cpf === '52998224725') {
        return { ...withAvatar, cpf: '11144477735' };
      }
      return withAvatar;
    });
    const missingSeeds = INITIAL_DEMO_REGISTRY.filter(
      (seed) => !saved.some((u) => u.uid === seed.uid),
    );
    return missingSeeds.length > 0 ? [...saved, ...missingSeeds] : saved;
  } catch {
    return INITIAL_DEMO_REGISTRY;
  }
}

function writeRegistry(users: UserProfile[]) {
  writeEphemeralValue(DEMO_REGISTRY_STORAGE, users);
}

function defaultProfileFromFirebase(user: User): UserProfile {
  const email = (user.email || '').toLowerCase();
  const now = new Date().toISOString();
  const cleanName = (user.displayName || 'Acadêmico(a) CAMBLU').trim().slice(0, 140) || 'Acadêmico(a) CAMBLU';
  return {
    uid: user.uid,
    name: cleanName,
    email,
    photoURL: user.photoURL || undefined,
    cpf: '',
    phone: '',
    affiliation: 'FURB',
    turma: '',
    isCalouro: false,
    membershipTier: 'none',
    membershipActive: false,
    membershipValidUntil: null,
    role: email === ADMIN_EMAIL ? 'admin' : 'student',
    profileCompleted: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [registry, setRegistry] = useState<UserProfile[]>(() => readRegistry());
  const [directorPerms, setDirectorPerms] = useState<{
    isAdmin: boolean;
    isPrimaryAdmin: boolean;
    canAccessCambluMulher: boolean;
  }>({ isAdmin: false, isPrimaryAdmin: false, canAccessCambluMulher: false });
  const [authEmailVerified, setAuthEmailVerified] = useState(false);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth || !db) {
      logInfo('Auth', 'Modo demonstração ativo; restaurando sessão efêmera em memória');
      try {
        const saved = readEphemeralValue<UserProfile>(DEMO_USER_STORAGE);
        if (saved) setProfile(withDemoAvatar(saved));
      } catch (err) {
        logError('Auth', 'AuthContext.loadDemoStorage', err);
        setProfile(null);
      }
      setLoading(false);
      return;
    }

    logInfo('Auth', 'Registrando listener Firebase onAuthStateChanged');
    let unsubDirectorDoc: (() => void) | null = null;

    const syncClaimsForCurrentUser = async (fbUser: User) => {
      try {
        const token = await fbUser.getIdToken();
        const res = await fetch(`${API_BASE_URL}/auth/sync-claims`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({}),
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          isAdmin?: boolean;
          isPrimaryAdmin?: boolean;
          canAccessCambluMulher?: boolean;
          claimsUpdated?: boolean;
        } | null;
        if (res.ok && payload?.ok) {
          if (payload.claimsUpdated) {
            await fbUser.getIdToken(true);
          }
          setDirectorPerms({
            isAdmin: Boolean(payload.isAdmin),
            isPrimaryAdmin: Boolean(payload.isPrimaryAdmin),
            canAccessCambluMulher: Boolean(payload.canAccessCambluMulher),
          });
          if (!payload.canAccessCambluMulher) {
            clearMulherUnlockToken();
            try {
              sessionStorage.removeItem('camblu.eproc.mulherUnlocked');
            } catch {
              // Ignora erros de armazenamento
            }
          }
        }
      } catch (err) {
        logWarn('Auth', 'Não foi possível sincronizar claims de diretoria via API', err);
      }
    };

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (unsubDirectorDoc) {
        unsubDirectorDoc();
        unsubDirectorDoc = null;
      }

      if (!fbUser) {
        logInfo('Auth', 'Usuário desconectado (onAuthStateChanged: null)');
        setProfile(null);
        setAuthEmailVerified(false);
        setDirectorPerms({ isAdmin: false, isPrimaryAdmin: false, canAccessCambluMulher: false });
        setLoading(false);
        return;
      }

      setAuthEmailVerified(Boolean(fbUser.emailVerified));
      const emailLower = (fbUser.email || '').trim().toLowerCase();
      const isPrimary = Boolean(emailLower === ADMIN_EMAIL && fbUser.emailVerified);
      if (isPrimary) {
        setDirectorPerms({ isAdmin: true, isPrimaryAdmin: true, canAccessCambluMulher: true });
      } else if (emailLower && fbUser.emailVerified) {
        unsubDirectorDoc = onSnapshot(
          doc(db!, 'boardDirectors', emailLower),
          (dirSnap) => {
            if (!dirSnap.exists() || dirSnap.data()?.active !== true) {
              setDirectorPerms({ isAdmin: false, isPrimaryAdmin: false, canAccessCambluMulher: false });
              clearMulherUnlockToken();
              return;
            }
            const dirData = dirSnap.data() || {};
            const hasMulher = Boolean(dirData.cambluMulherAccess);
            setDirectorPerms({
              isAdmin: true,
              isPrimaryAdmin: false,
              canAccessCambluMulher: hasMulher,
            });
            if (!hasMulher) {
              clearMulherUnlockToken();
              try {
                sessionStorage.removeItem('camblu.eproc.mulherUnlocked');
              } catch {
                // Ignora erros de armazenamento
              }
            }
          },
          () => {
            setDirectorPerms({ isAdmin: false, isPrimaryAdmin: false, canAccessCambluMulher: false });
          },
        );
      }

      void syncClaimsForCurrentUser(fbUser);

      logInfo('Auth', 'Sessão Firebase detectada', {
        uid: fbUser.uid,
        email: fbUser.email,
        emailVerified: fbUser.emailVerified,
        hasPhotoURL: Boolean(fbUser.photoURL),
      });
      try {
        const ref = doc(db!, 'users', fbUser.uid);
        const snap = await getDoc(ref);
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          const freshPhoto = fbUser.photoURL || data.photoURL || undefined;
          logInfo('Auth', 'Perfil Firestore carregado', {
            uid: fbUser.uid,
            role: isPrimary ? 'admin' : data.role,
            profileCompleted: data.profileCompleted,
            hasPhotoURL: Boolean(freshPhoto),
          });
          if (
            fbUser.photoURL &&
            fbUser.photoURL !== data.photoURL &&
            (data.name || '').trim().length >= 2
          ) {
            void updateDoc(ref, {
              photoURL: fbUser.photoURL,
              updatedAt: new Date().toISOString(),
            }).catch((err) => {
              logWarn('Auth', 'Falha não-crítica ao sincronizar photoURL do Google no Firestore', err);
            });
          }
          setProfile({
            ...data,
            photoURL: freshPhoto,
            role: isPrimary ? 'admin' : data.role,
          });
        } else {
          const fresh = defaultProfileFromFirebase(fbUser);
          logInfo('Auth', 'Criando novo documento de perfil no Firestore users/{uid}', {
            uid: fbUser.uid,
            email: fresh.email,
          });
          await setDoc(ref, stripUndefinedDeep(fresh));
          setProfile(fresh);
        }
      } catch (err) {
        logError('Auth', 'AuthContext.onAuthStateChanged -> getDoc/setDoc users', err, {
          uid: fbUser.uid,
          email: fbUser.email,
        });
        setProfile(defaultProfileFromFirebase(fbUser));
      } finally {
        setLoading(false);
      }
    });

    return () => {
      if (unsubDirectorDoc) unsubDirectorDoc();
      unsub();
    };
  }, []);

  const persistDemoProfile = (next: UserProfile) => {
    setProfile(next);
    writeEphemeralValue(DEMO_USER_STORAGE, next);
    setRegistry((prev) => {
      const filtered = prev.filter((u) => u.uid !== next.uid);
      const updated = [...filtered, next];
      writeRegistry(updated);
      return updated;
    });
  };

  const signInWithGoogle = async (demoRole: 'student' | 'admin' = 'student') => {
    if (isFirebaseConfigured && auth) {
      logInfo('Auth', 'Abrindo popup Google Sign-In');
      try {
        const cred = await signInWithPopup(auth, googleProvider);
        logInfo('Auth', 'Google Sign-In autenticado com sucesso', {
          uid: cred.user.uid,
          email: cred.user.email,
          hasPhotoURL: Boolean(cred.user.photoURL),
        });
      } catch (err) {
        logError('Auth', 'AuthContext.signInWithGoogle -> signInWithPopup', err);
        throw err;
      }
      return;
    }

    const now = new Date().toISOString();
    const targetEmail = demoRole === 'admin' ? ADMIN_EMAIL : 'marina.demo@furb.br';
    const existing = registry.find((u) => u.email.toLowerCase() === targetEmail);
    if (existing) {
      persistDemoProfile(existing);
      return;
    }

    const adminUser: UserProfile = {
      uid: demoRole === 'admin' ? 'camblu-admin-demo' : 'demo-student-new',
      name: demoRole === 'admin' ? 'Gestão CAMBLU (Admin)' : 'Estudante Demo MEDFURB',
      email: targetEmail,
      photoURL: DEMO_AVATAR_URL,
      cpf: demoRole === 'admin' ? '11144477735' : '',
      phone: demoRole === 'admin' ? '4733210277' : '',
      affiliation: 'FURB',
      turma: demoRole === 'admin' ? '63' : '',
      isCalouro: false,
      membershipTier: demoRole === 'admin' ? 'lendario' : 'none',
      membershipCycle: demoRole === 'admin' ? 'semestral' : undefined,
      membershipActive: demoRole === 'admin',
      membershipValidUntil: demoRole === 'admin' ? '2027-06-30T00:00:00.000Z' : null,
      role: demoRole === 'admin' ? 'admin' : 'student',
      profileCompleted: demoRole === 'admin',
      createdAt: now,
      updatedAt: now,
    };
    persistDemoProfile(adminUser);
  };

  const signOut = useCallback(async () => {
    clearMulherUnlockToken();
    try {
      sessionStorage.removeItem('camblu.eproc.mulherUnlocked');
    } catch {
      // Ignora erros de armazenamento
    }
    setAuthEmailVerified(false);
    setDirectorPerms({ isAdmin: false, isPrimaryAdmin: false, canAccessCambluMulher: false });
    if (isFirebaseConfigured && auth) {
      await fbSignOut(auth);
      setProfile(null);
      return;
    }
    removeEphemeralValue(DEMO_USER_STORAGE);
    try {
      localStorage.removeItem(DEMO_USER_STORAGE);
      localStorage.removeItem(DEMO_REGISTRY_STORAGE);
    } catch {
      // Ignora erros de armazenamento
    }
    setProfile(null);
  }, []);

  const saveProfile = async (
    input: ProfileInput,
  ): Promise<{
    claimedCertificatesCount?: number;
    profileCompleted?: boolean;
    missingFields?: string[];
  }> => {
    if (!profile) return {};
    const now = new Date().toISOString();
    const cleanName = input.name.trim().slice(0, 140) || (profile.name || '').trim() || 'Acadêmico(a) CAMBLU';
    const cleanCpf = digitsOnly(input.cpf).slice(0, 14);
    const cleanPhone = digitsOnly(input.phone).slice(0, 20);
    const isFurb = input.affiliation === 'FURB';
    const cleanTurma = isFurb ? digitsOnly(input.turma || '').slice(0, 12) : undefined;
    const cleanTshirt = input.isCalouro ? input.tshirtSize : undefined;

    const missingFields: string[] = [];
    if (cleanName.length < 2) missingFields.push('nome');
    if (!isValidCpf(cleanCpf)) missingFields.push('CPF');
    if (cleanPhone.length < 10 || cleanPhone.length > 15) missingFields.push('WhatsApp');
    if (isFurb && !cleanTurma) missingFields.push('turma');
    const isProfileCompleted = missingFields.length === 0;

    const resolvedEnrollmentUrl = !isFurb
      ? undefined
      : input.enrollmentSummaryUrl === null
        ? undefined
        : input.enrollmentSummaryUrl !== undefined
          ? input.enrollmentSummaryUrl
          : profile.enrollmentSummaryUrl;
    const resolvedEnrollmentFileName =
      resolvedEnrollmentUrl && isFurb
        ? input.enrollmentSummaryFileName ?? profile.enrollmentSummaryFileName
        : undefined;
    const resolvedEnrollmentUploadedAt =
      resolvedEnrollmentUrl && isFurb
        ? input.enrollmentSummaryUploadedAt ?? profile.enrollmentSummaryUploadedAt
        : undefined;

    const prevCpfDigits = digitsOnly(profile.cpf || '');
    const cpfSwappedOrRemoved = Boolean(prevCpfDigits && cleanCpf !== prevCpfDigits);
    const identityChanged =
      cleanName !== (profile.name || '').trim() ||
      cpfSwappedOrRemoved ||
      input.affiliation !== profile.affiliation ||
      (resolvedEnrollmentUrl || '') !== (profile.enrollmentSummaryUrl || '');

    const shouldResetEnrollment = Boolean(identityChanged && (profile.enrollmentVerified || !isFurb));

    const updated: UserProfile = {
      ...profile,
      name: cleanName,
      cpf: cleanCpf,
      phone: cleanPhone,
      affiliation: input.affiliation,
      turma: cleanTurma,
      isCalouro: input.isCalouro,
      tshirtSize: cleanTshirt,
      enrollmentSummaryUrl: resolvedEnrollmentUrl,
      enrollmentSummaryFileName: resolvedEnrollmentFileName,
      enrollmentSummaryUploadedAt: resolvedEnrollmentUploadedAt,
      ...(shouldResetEnrollment
        ? {
            enrollmentVerified: false,
            enrollmentVerifiedAt: undefined,
            enrollmentVerifiedUntil: null,
            enrollmentVerificationSemester: undefined,
            enrollmentVerificationReason: undefined,
          }
        : {}),
      profileCompleted: isProfileCompleted,
      updatedAt: now,
    };

    if (isFirebaseConfigured && db) {
      logInfo('Auth', 'Salvando perfil e reservando CPF atomicamente via /api/profile/save', {
        uid: profile.uid,
        affiliation: updated.affiliation,
        isCalouro: updated.isCalouro,
        hasEnrollmentPdf: Boolean(updated.enrollmentSummaryUrl),
      });
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(`${API_BASE_URL}/profile/save`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: cleanName,
            cpf: cleanCpf,
            phone: digitsOnly(input.phone).slice(0, 20),
            affiliation: input.affiliation,
            turma: isFurb ? cleanTurma || '' : undefined,
            isCalouro: input.isCalouro,
            tshirtSize: cleanTshirt,
            enrollmentSummaryUrl: resolvedEnrollmentUrl ?? null,
            enrollmentSummaryFileName: resolvedEnrollmentFileName ?? null,
            enrollmentSummaryUploadedAt: resolvedEnrollmentUploadedAt ?? null,
          }),
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          profile?: UserProfile;
          claimedCertificatesCount?: number;
          missingFields?: string[];
        } | null;
        if (!res.ok || !payload?.ok || !payload.profile) {
          throw new Error(payload?.error || `Falha ao salvar cadastro (HTTP ${res.status}).`);
        }

        if (!isFurb && profile.enrollmentSummaryUrl && storage) {
          void deleteObject(
            storageRef(storage, `enrollment-summaries/${profile.uid}/resumo-matricula.pdf`),
          ).catch(() => {
            // Ignora ausência do arquivo no bucket ao alternar para vínculo externo.
          });
        }

        setProfile(payload.profile);
        return {
          claimedCertificatesCount:
            typeof payload.claimedCertificatesCount === 'number'
              ? payload.claimedCertificatesCount
              : 0,
          profileCompleted: Boolean(payload.profile.profileCompleted),
          missingFields: Array.isArray(payload.missingFields) ? payload.missingFields : [],
        };
      } catch (err) {
        logError('Auth', 'AuthContext.saveProfile -> POST /api/profile/save', err, { uid: profile.uid });
        throw err;
      }
    }

    const duplicateDemo = registry.find(
      (u) => u.uid !== profile.uid && digitsOnly(u.cpf) === cleanCpf && cleanCpf.length === 11,
    );
    if (duplicateDemo) {
      throw new Error('Este CPF já está cadastrado em outra conta CAMBLU.');
    }
    persistDemoProfile(updated);
    return {
      claimedCertificatesCount: 0,
      profileCompleted: isProfileCompleted,
      missingFields,
    };
  };

  const uploadEnrollmentSummaryPdf = async (file: File): Promise<EnrollmentUploadResult> => {
    if (!profile) {
      throw new Error('Faça login para enviar o resumo de matrícula.');
    }
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      throw new Error('Envie um arquivo em formato PDF válido (.pdf).');
    }
    if (file.size > ENROLLMENT_PDF_MAX_BYTES) {
      throw new Error('O PDF do resumo de matrícula deve ter no máximo 10 MB.');
    }

    const cleanFileName = (file.name || 'resumo-matricula.pdf').trim().slice(0, 140) || 'resumo-matricula.pdf';
    const uploadedAt = new Date().toISOString();

    if (isFirebaseConfigured && storage && db) {
      logInfo('Perfil', 'Enviando resumo de matrícula PDF para Firebase Storage', {
        uid: profile.uid,
        fileName: cleanFileName,
        bytes: file.size,
      });
      try {
        const fileRef = storageRef(storage, `enrollment-summaries/${profile.uid}/resumo-matricula.pdf`);
        await uploadBytes(fileRef, file, {
          contentType: 'application/pdf',
          contentDisposition: 'inline; filename="resumo-matricula.pdf"',
        });
        const url = await getDownloadURL(fileRef);

        const userRef = doc(db, 'users', profile.uid);
        const existingSnap = await getDoc(userRef);
        if (existingSnap.exists()) {
          await updateDoc(userRef, {
            enrollmentSummaryUrl: url,
            enrollmentSummaryFileName: cleanFileName,
            enrollmentSummaryUploadedAt: uploadedAt,
            enrollmentVerified: false,
            enrollmentVerifiedAt: null,
            enrollmentVerifiedUntil: null,
            enrollmentVerificationSemester: null,
            enrollmentVerificationReason: null,
            updatedAt: uploadedAt,
          });
        }

        setProfile((prev) =>
          prev
            ? {
                ...prev,
                enrollmentSummaryUrl: url,
                enrollmentSummaryFileName: cleanFileName,
                enrollmentSummaryUploadedAt: uploadedAt,
                enrollmentVerified: false,
                enrollmentVerifiedAt: undefined,
                enrollmentVerifiedUntil: null,
                enrollmentVerificationSemester: undefined,
                enrollmentVerificationReason: undefined,
              }
            : prev,
        );
        logInfo('Perfil', 'Resumo de matrícula PDF salvo com sucesso', { uid: profile.uid });
        return { url, fileName: cleanFileName, uploadedAt };
      } catch (err) {
        logError('Perfil', 'AuthContext.uploadEnrollmentSummaryPdf -> Storage/Firestore', err, {
          uid: profile.uid,
        });
        throw err;
      }
    }

    if (file.size > DEMO_PDF_MAX_BYTES) {
      throw new Error('No modo demonstração local, o PDF deve ter até 2 MB.');
    }

    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Não foi possível ler o PDF selecionado.'));
      reader.readAsDataURL(file);
    });

    persistDemoProfile({
      ...profile,
      enrollmentSummaryUrl: url,
      enrollmentSummaryFileName: cleanFileName,
      enrollmentSummaryUploadedAt: uploadedAt,
      updatedAt: uploadedAt,
    });
    return { url, fileName: cleanFileName, uploadedAt };
  };

  const verifyEnrollmentSummary = async (): Promise<EnrollmentVerifyResult> => {
    if (!profile) {
      throw new Error('Faça login para verificar o resumo de matrícula.');
    }

    if (isFirebaseConfigured && auth && db) {
      logInfo('Perfil', 'Solicitando verificação automática do resumo de matrícula', { uid: profile.uid });
      const headers = await getAuthHeaders();
      const resp = await fetch(`${API_BASE_URL}/profile/verify-enrollment`, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      const data = (await resp.json().catch(() => null)) as
        | (EnrollmentVerifyResult & { ok?: boolean; error?: string })
        | null;
      if (!resp.ok || !data || typeof data.verified !== 'boolean') {
        throw new Error(data?.error || 'Não foi possível verificar o resumo de matrícula.');
      }

      setProfile((prev) =>
        prev
          ? {
              ...prev,
              enrollmentVerified: data.verified,
              enrollmentVerifiedAt: data.verifiedAt,
              enrollmentVerifiedUntil: data.validUntil,
              enrollmentVerificationSemester: data.semester,
              enrollmentVerificationReason: data.reason,
            }
          : prev,
      );
      return {
        verified: data.verified,
        semester: data.semester,
        validUntil: data.validUntil,
        verifiedAt: data.verifiedAt,
        reason: data.reason,
      };
    }

    const nowIso = new Date().toISOString();
    const sem = resolveSemesterWindow();
    const demoResult: EnrollmentVerifyResult = {
      verified: true,
      semester: sem.semesterLabel,
      validUntil: sem.validUntilIso,
      verifiedAt: nowIso,
      reason: `Matrícula em Medicina na FURB confirmada para o semestre ${sem.semesterLabel} (modo demonstração).`,
    };
    persistDemoProfile({
      ...profile,
      enrollmentVerified: true,
      enrollmentVerifiedAt: nowIso,
      enrollmentVerifiedUntil: sem.validUntilIso,
      enrollmentVerificationSemester: sem.semesterLabel,
      enrollmentVerificationReason: demoResult.reason,
      updatedAt: nowIso,
    });
    return demoResult;
  };

  const removeEnrollmentSummaryPdf = async () => {
    if (!profile) return;
    const now = new Date().toISOString();

    if (isFirebaseConfigured && storage && db) {
      logInfo('Perfil', 'Removendo resumo de matrícula PDF do perfil', { uid: profile.uid });
      try {
        const fileRef = storageRef(storage, `enrollment-summaries/${profile.uid}/resumo-matricula.pdf`);
        await deleteObject(fileRef).catch((err) => {
          const code = (err as { code?: string })?.code;
          if (code !== 'storage/object-not-found') {
            throw err;
          }
        });

        const userRef = doc(db, 'users', profile.uid);
        const existingSnap = await getDoc(userRef);
        if (existingSnap.exists()) {
          await updateDoc(userRef, {
            enrollmentSummaryUrl: deleteField(),
            enrollmentSummaryFileName: deleteField(),
            enrollmentSummaryUploadedAt: deleteField(),
            enrollmentVerified: false,
            enrollmentVerifiedAt: null,
            enrollmentVerifiedUntil: null,
            enrollmentVerificationSemester: null,
            enrollmentVerificationReason: null,
            updatedAt: now,
          });
        }

        setProfile((prev) =>
          prev
            ? {
                ...prev,
                enrollmentSummaryUrl: undefined,
                enrollmentSummaryFileName: undefined,
                enrollmentSummaryUploadedAt: undefined,
                enrollmentVerified: false,
                enrollmentVerifiedAt: undefined,
                enrollmentVerifiedUntil: null,
                enrollmentVerificationSemester: undefined,
                enrollmentVerificationReason: undefined,
              }
            : prev,
        );
        logInfo('Perfil', 'Resumo de matrícula PDF removido com sucesso', { uid: profile.uid });
      } catch (err) {
        logError('Perfil', 'AuthContext.removeEnrollmentSummaryPdf -> Storage/Firestore', err, {
          uid: profile.uid,
        });
        throw err;
      }
      return;
    }

    persistDemoProfile({
      ...profile,
      enrollmentSummaryUrl: undefined,
      enrollmentSummaryFileName: undefined,
      enrollmentSummaryUploadedAt: undefined,
      enrollmentVerified: false,
      enrollmentVerifiedAt: undefined,
      enrollmentVerifiedUntil: null,
      enrollmentVerificationSemester: undefined,
      enrollmentVerificationReason: undefined,
      updatedAt: now,
    });
  };

  const updateMembershipLocal = async (
    tier: MembershipTier,
    cycle: MembershipCycle,
    priceCents?: number | null,
  ) => {
    if (!profile) return;
    const months = cycle === 'mensal' ? 1 : 6;
    const nowIso = new Date().toISOString();
    const valid = addMonthsClamped(new Date(), months);
    const updated: UserProfile = {
      ...profile,
      membershipTier: tier,
      membershipCycle: cycle,
      membershipPriceCents: tier === 'none' ? null : (typeof priceCents === 'number' ? priceCents : profile.membershipPriceCents ?? null),
      membershipActive: tier !== 'none',
      membershipSubscribedAt: tier === 'none' ? null : nowIso,
      membershipValidUntil: tier === 'none' ? null : valid.toISOString(),
      updatedAt: nowIso,
    };

    if (isFirebaseConfigured && db) {
      logInfo('Auth', 'Atualizando nível do Clube CAMBLU no Firestore users/{uid}', {
        uid: profile.uid,
        tier,
        cycle,
      });
      try {
        await setDoc(doc(db, 'users', profile.uid), stripUndefinedDeep(updated), { merge: true });
        setProfile(updated);
      } catch (err) {
        logError('Auth', 'AuthContext.updateMembershipLocal -> setDoc users', err, {
          uid: profile.uid,
          tier,
        });
        throw err;
      }
      return;
    }
    persistDemoProfile(updated);
  };

  const cancelClubMembership = async () => {
    if (!profile) return;
    const updatedAt = new Date().toISOString();

    if (isFirebaseConfigured && db) {
      logInfo('Auth', 'Cancelando assinatura do Clube CAMBLU via /api/club/cancel', { uid: profile.uid });
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(`${API_BASE_URL}/club/cancel`, {
          method: 'POST',
          headers,
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || `HTTP ${res.status} ao cancelar assinatura.`);
        }
        setProfile((prev) =>
          prev
            ? {
                ...prev,
                membershipActive: false,
                membershipTier: 'none',
                membershipCycle: undefined,
                membershipPriceCents: null,
                membershipValidUntil: null,
                updatedAt,
              }
            : prev,
        );
      } catch (err) {
        logError('Auth', 'AuthContext.cancelClubMembership -> POST /api/club/cancel', err, {
          uid: profile.uid,
        });
        throw err;
      }
      return;
    }

    persistDemoProfile({
      ...profile,
      membershipActive: false,
      membershipTier: 'none',
      membershipCycle: undefined,
      membershipPriceCents: null,
      membershipValidUntil: null,
      updatedAt,
    });
  };

  const findDemoUserByCpf = (cpf: string) => {
    const target = digitsOnly(cpf);
    return registry.find((u) => digitsOnly(u.cpf) === target) || null;
  };

  const demoDirectorMatch = useMemo(() => {
    if (isFirebaseConfigured || !profile?.email) return null;
    const emailLower = profile.email.toLowerCase();
    return readDemoDirectors().find((d) => d.email === emailLower && d.active) || null;
  }, [profile?.email, profile?.updatedAt]);

  const isPrimaryAdmin = isFirebaseConfigured
    ? Boolean(profile && authEmailVerified && directorPerms.isPrimaryAdmin)
    : Boolean(profile && profile.email.toLowerCase() === ADMIN_EMAIL);

  const isAdmin = isFirebaseConfigured
    ? Boolean(
        profile &&
          authEmailVerified &&
          (directorPerms.isAdmin || profile.email.toLowerCase() === ADMIN_EMAIL),
      )
    : Boolean(
        profile &&
          (profile.email.toLowerCase() === ADMIN_EMAIL ||
            profile.role === 'admin' ||
            Boolean(demoDirectorMatch)),
      );

  const canAccessCambluMulher = isFirebaseConfigured
    ? Boolean(isPrimaryAdmin || (isAdmin && directorPerms.canAccessCambluMulher))
    : Boolean(isPrimaryAdmin || (isAdmin && (demoDirectorMatch?.cambluMulherAccess ?? profile?.role === 'admin')));

  const latestActionsRef = useRef({
    signInWithGoogle,
    saveProfile,
    uploadEnrollmentSummaryPdf,
    verifyEnrollmentSummary,
    removeEnrollmentSummaryPdf,
    updateMembershipLocal,
    cancelClubMembership,
    findDemoUserByCpf,
  });
  latestActionsRef.current = {
    signInWithGoogle,
    saveProfile,
    uploadEnrollmentSummaryPdf,
    verifyEnrollmentSummary,
    removeEnrollmentSummaryPdf,
    updateMembershipLocal,
    cancelClubMembership,
    findDemoUserByCpf,
  };

  const stableSignIn = useCallback(
    (demoRole?: 'student' | 'admin') => latestActionsRef.current.signInWithGoogle(demoRole),
    [],
  );
  const stableSaveProfile = useCallback(
    (input: ProfileInput) => latestActionsRef.current.saveProfile(input),
    [],
  );
  const stableUploadPdf = useCallback(
    (file: File) => latestActionsRef.current.uploadEnrollmentSummaryPdf(file),
    [],
  );
  const stableVerifyPdf = useCallback(
    () => latestActionsRef.current.verifyEnrollmentSummary(),
    [],
  );
  const stableRemovePdf = useCallback(
    () => latestActionsRef.current.removeEnrollmentSummaryPdf(),
    [],
  );
  const stableUpdateMembership = useCallback(
    (tier: MembershipTier, cycle: MembershipCycle, priceCents?: number | null) =>
      latestActionsRef.current.updateMembershipLocal(tier, cycle, priceCents),
    [],
  );
  const stableCancelMembership = useCallback(
    () => latestActionsRef.current.cancelClubMembership(),
    [],
  );
  const stableFindDemoUserByCpf = useCallback(
    (cpf: string) => latestActionsRef.current.findDemoUserByCpf(cpf),
    [],
  );

  const authValue = useMemo<AuthContextValue>(
    () => ({
      profile,
      loading,
      isAdmin,
      isPrimaryAdmin,
      canAccessCambluMulher,
      isDemoMode: !isFirebaseConfigured && !isProductionHostname,
      signInWithGoogle: stableSignIn,
      signOut,
      saveProfile: stableSaveProfile,
      uploadEnrollmentSummaryPdf: stableUploadPdf,
      verifyEnrollmentSummary: stableVerifyPdf,
      removeEnrollmentSummaryPdf: stableRemovePdf,
      updateMembershipLocal: stableUpdateMembership,
      cancelClubMembership: stableCancelMembership,
      findDemoUserByCpf: stableFindDemoUserByCpf,
      allDemoUsers: registry,
    }),
    [
      profile,
      loading,
      isAdmin,
      isPrimaryAdmin,
      canAccessCambluMulher,
      stableSignIn,
      signOut,
      stableSaveProfile,
      stableUploadPdf,
      stableVerifyPdf,
      stableRemovePdf,
      stableUpdateMembership,
      stableCancelMembership,
      stableFindDemoUserByCpf,
      registry,
    ],
  );

  return <AuthContext.Provider value={authValue}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
