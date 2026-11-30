import type { Metadata } from 'next';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';

export const metadata: Metadata = {
  title: 'Recuperar sua conta — Zeloo',
  // O token vem no fragmento e sai da barra ao ser lido; sem Referer, nem o
  // endereço desta página vaza para links e recursos externos.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

/** Link "Não fui eu" do aviso de e-mail trocado, enviado ao endereço antigo. */
export default function RecuperarContaPage() {
  return <ResetPasswordForm mode="revert-email" />;
}
