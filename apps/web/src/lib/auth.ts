import { apiClient } from './api-client';

export interface Address {
  postalCode?: string | null;
  street?: string | null;
  addressNumber?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
}

export interface User extends Address {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  profileType: 'individual' | 'business';
  hasProfile: boolean;
  /** `true` quando há um número de WhatsApp verificado ligado à conta. */
  whatsappVerified?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Tela inicial do app para o perfil do usuário. */
export function appHomePath(user: Pick<User, 'profileType'>): string {
  return user.profileType === 'business' ? '/app/empresa/dashboard' : '/app/pessoal/dashboard';
}

export async function register(data: {
  name: string;
  email: string;
  phone: string;
  password: string;
  // Endereço e CPF são opcionais no cadastro: exigidos só ao assinar.
  postalCode?: string;
  street?: string;
  addressNumber?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  profileType: 'individual' | 'business';
  cpf?: string;
  birthDate?: string;
  companyName?: string;
  tradeName?: string;
  cnpj?: string;
}): Promise<User> {
  return apiClient.post<User>('/auth/register', data);
}

/**
 * Entra na conta. `remember` é o "Manter conectado": sem ele, a sessão acaba ao
 * fechar o navegador ou depois de 2 h sem uso (12 h no máximo).
 */
export async function login(data: {
  email: string;
  password: string;
  remember?: boolean;
}): Promise<User> {
  return apiClient.post<User>('/auth/login', data);
}

/** Resposta do pedido de link. É a mesma para qualquer e-mail, com conta ou sem. */
export interface ForgotPasswordResponse {
  message: string;
  /** Validade do link enviado. */
  expiresInMinutes: number;
  /** Espera antes de pedir outro link para o mesmo e-mail. */
  retryAfterSeconds: number;
}

/** Pede o link de redefinição de senha. */
export async function forgotPassword(email: string): Promise<ForgotPasswordResponse> {
  return apiClient.post<ForgotPasswordResponse>('/auth/forgot-password', { email });
}

/** Troca a senha pelo token do link. Encerra todas as sessões da conta. */
export async function resetPassword(data: {
  token: string;
  newPassword: string;
}): Promise<{ message: string }> {
  return apiClient.post<{ message: string }>('/auth/reset-password', data);
}

/**
 * "Não fui eu": pelo link do aviso enviado ao e-mail antigo, devolve a conta a
 * ele com a senha nova. Encerra todas as sessões da conta.
 */
export async function revertEmailChange(data: {
  token: string;
  newPassword: string;
}): Promise<{ message: string }> {
  return apiClient.post<{ message: string }>('/auth/email-change/revert', data);
}

export async function logout(): Promise<void> {
  await apiClient.post('/auth/logout', {});
}

/** Um aparelho conectado à conta (`GET /auth/sessions`). */
export interface ActiveSession {
  id: string;
  browser: string | null;
  os: string | null;
  mobile: boolean;
  createdAt: string;
  /** Aproximado: a sessão registra o uso ao se renovar (a cada 15 min de uso). */
  lastUsedAt: string;
  /** Entrou com "Manter conectado". */
  persistent: boolean;
  /** É a sessão deste navegador. */
  current: boolean;
}

/** Aparelhos conectados à conta. */
export async function listSessions(): Promise<ActiveSession[]> {
  return apiClient.get<ActiveSession[]>('/auth/sessions');
}

/** Desconecta um aparelho (não o deste navegador: esse sai por "Sair"). */
export async function revokeSession(id: string): Promise<void> {
  await apiClient.delete(`/auth/sessions/${encodeURIComponent(id)}`);
}

/** Encerra a sessão em todos os dispositivos, inclusive neste. */
export async function logoutAll(): Promise<void> {
  await apiClient.post('/auth/logout-all', {});
}

export async function getMe(): Promise<User> {
  return apiClient.get<User>('/auth/me');
}

/**
 * Atualiza os dados da conta. O telefone não muda por aqui: só pela verificação
 * do WhatsApp (`lib/whatsapp.ts`). Trocar o e-mail exige `currentPassword`.
 */
export async function updateMe(data: {
  name?: string;
  email?: string;
  currentPassword?: string;
  postalCode?: string;
  street?: string;
  addressNumber?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
}): Promise<User> {
  return apiClient.patch<User>('/users/me', data);
}

export interface IndividualProfile {
  cpf: string;
  birthDate?: string | null;
}

export interface BusinessProfile {
  companyName: string;
  tradeName?: string | null;
  cnpj: string;
}

export interface ProfileResponse {
  profileType: 'individual' | 'business';
  individualProfile?: IndividualProfile | null;
  businessProfile?: BusinessProfile | null;
}

export async function getProfile(): Promise<ProfileResponse> {
  return apiClient.get<ProfileResponse>('/users/me/profile');
}

export async function updateIndividualProfile(data: {
  cpf: string;
  birthDate?: string;
}): Promise<IndividualProfile> {
  return apiClient.post<IndividualProfile>('/users/me/profile/individual', data);
}

export async function updateBusinessProfile(data: {
  companyName: string;
  tradeName?: string;
  cnpj: string;
}): Promise<BusinessProfile> {
  return apiClient.post<BusinessProfile>('/users/me/profile/business', data);
}

export async function updatePassword(data: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ message: string }> {
  return apiClient.patch<{ message: string }>('/users/me/password', data);
}
