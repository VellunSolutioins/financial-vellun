'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { LinkIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { useToast } from '@/components/ui/toast';
import { textLink } from '@/components/marketing/styles';
import { useAuth } from '@/contexts/auth-context';
import { ApiClientError } from '@/lib/api-client';
import { resetPassword, revertEmailChange } from '@/lib/auth';
import { apiErrorMessages } from './api-errors';
import { FormAlert } from './form-alert';
import { FormField, fieldControlClass } from './form-field';

/** Formato do token gerado pela API: 32 bytes em hexadecimal. */
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

const schema = z
  .object({
    newPassword: z.string().min(8, 'Senha deve ter ao menos 8 caracteres'),
    confirmPassword: z.string(),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    message: 'As senhas não coincidem',
    path: ['confirmPassword'],
  });
type FormData = z.infer<typeof schema>;

/**
 * As duas telas que trocam a senha por um link de e-mail:
 * - `reset`: "Esqueci minha senha" (`/redefinir-senha`);
 * - `revert-email`: "Não fui eu" do aviso de e-mail trocado (`/recuperar-conta`),
 *   que também devolve a conta ao e-mail antigo.
 */
export type PasswordLinkMode = 'reset' | 'revert-email';

const MODES: Record<
  PasswordLinkMode,
  {
    title: string;
    intro: string;
    submit: (data: { token: string; newPassword: string }) => Promise<unknown>;
    success: string;
    invalidLink: string;
    retry: { href: string; label: string };
  }
> = {
  reset: {
    title: 'Criar senha nova',
    intro: 'Ao salvar, você sai da conta em todos os aparelhos e entra de novo com a senha nova.',
    submit: resetPassword,
    success: 'Senha redefinida! Entre com a senha nova.',
    invalidLink:
      'Abra de novo o link que enviamos por e-mail. Se ele já expirou ou já foi usado, peça um novo: cada link vale por pouco tempo e só funciona uma vez.',
    retry: { href: '/esqueci-senha', label: 'Pedir um novo link' },
  },
  'revert-email': {
    title: 'Recuperar sua conta',
    intro:
      'A conta volta para este e-mail. Crie uma senha nova: quem trocou o e-mail conhece a antiga. Ao salvar, a conta é desconectada de todos os aparelhos.',
    submit: revertEmailChange,
    success: 'Conta recuperada! Entre com o seu e-mail e a senha nova.',
    invalidLink:
      'Abra de novo o link do aviso que enviamos ao seu e-mail. Ele só funciona uma vez e vale por 7 dias. Se você já o usou, a conta já voltou para o seu e-mail: entre com a senha que criou.',
    retry: { href: '/login', label: 'Ir para o login' },
  },
};

/**
 * Token do link (`/redefinir-senha#token=…`). Ele vem no fragmento, que o
 * navegador não manda a servidor nenhum; ao lê-lo, a tela o tira da barra de
 * endereço, para não ficar no histórico. Por isso recarregar a página perde o
 * token: é abrir o link do e-mail de novo.
 *
 * `null` enquanto não leu (o fragmento só existe no navegador); `''` quando o
 * link veio sem token.
 *
 * Também relê no `hashchange`: colar o link do e-mail numa aba que já está
 * nesta página só troca o fragmento, sem recarregar nada.
 */
function useTokenFromHash(): string | null {
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    const read = () => {
      const value = new URLSearchParams(window.location.hash.slice(1)).get('token');
      if (value !== null) {
        setToken(value);
        window.history.replaceState(null, '', window.location.pathname);
      } else {
        // Num segundo efeito (Strict Mode em dev), a barra já está limpa: mantém o lido.
        setToken((current) => current ?? '');
      }
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  return token;
}

function InvalidLink({ mode, message }: { mode: PasswordLinkMode; message?: string }) {
  const { invalidLink, retry } = MODES[mode];
  return (
    <div className="mx-auto w-full max-w-[420px]">
      <LinkIcon aria-hidden className="h-10 w-10 text-danger" />
      <h1 className="mt-4 text-3xl font-bold tracking-tight text-ink">Link inválido</h1>
      <p className="mt-3 text-base text-ink-muted" role="alert">
        {message ?? invalidLink}
      </p>
      <Button asChild size="xl" className="mt-8 w-full hover:bg-primary-hover">
        <Link href={retry.href}>{retry.label}</Link>
      </Button>
      {retry.href !== '/login' && (
        <p className="mt-4 text-center text-base text-ink-muted">
          <Link href="/login" className={textLink}>
            Voltar para o login
          </Link>
        </p>
      )}
    </div>
  );
}

/** Nova senha a partir de um link de e-mail (`#token=…`); ver `PasswordLinkMode`. */
export function ResetPasswordForm({ mode = 'reset' }: { mode?: PasswordLinkMode }) {
  const copy = MODES[mode];
  const router = useRouter();
  const toast = useToast();
  const { setUser } = useAuth();
  const token = useTokenFromHash();

  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [linkError, setLinkError] = useState<string | null>(null);
  // Mantém o botão travado entre a troca aceita e a ida para o login.
  const [redirecting, setRedirecting] = useState(false);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({ resolver: zodResolver(schema), mode: 'onTouched' });

  // Antes de ler o fragmento, nada: evita piscar a tela de link inválido.
  if (token === null) return null;
  if (!TOKEN_PATTERN.test(token)) return <InvalidLink mode={mode} />;
  if (linkError) return <InvalidLink mode={mode} message={linkError} />;

  const busy = isSubmitting || redirecting;

  const onSubmit = async (data: FormData) => {
    setFormErrors([]);
    try {
      await copy.submit({ token, newPassword: data.newPassword });
      // A troca encerra todas as sessões, inclusive a deste navegador.
      setUser(null);
      setRedirecting(true);
      toast.success(copy.success);
      router.replace('/login');
    } catch (e) {
      if (e instanceof ApiClientError) {
        const tokenError = e.fieldErrors.find((item) => item.field === 'token');
        if (tokenError) {
          setLinkError(tokenError.message);
          return;
        }
        const passwordError = e.fieldErrors.find((item) => item.field === 'newPassword');
        if (passwordError) {
          setError('newPassword', { message: passwordError.message }, { shouldFocus: true });
          return;
        }
      }
      setFormErrors(apiErrorMessages(e));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[420px]">
      <h1 className="text-3xl font-bold tracking-tight text-ink">{copy.title}</h1>
      <p className="mt-2 text-base text-ink-muted">{copy.intro}</p>

      <form noValidate onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-5">
        <FormField
          id="reset-password"
          label="Senha nova"
          hint="Mínimo de 8 caracteres."
          error={errors.newPassword?.message}
        >
          {(control) => (
            <PasswordInput
              {...control}
              autoComplete="new-password"
              className={fieldControlClass}
              {...register('newPassword')}
            />
          )}
        </FormField>
        <FormField
          id="reset-confirm-password"
          label="Confirme a senha nova"
          error={errors.confirmPassword?.message}
        >
          {(control) => (
            <PasswordInput
              {...control}
              autoComplete="new-password"
              className={fieldControlClass}
              {...register('confirmPassword')}
            />
          )}
        </FormField>

        <FormAlert messages={formErrors} />

        <Button type="submit" size="xl" disabled={busy} className="w-full hover:bg-primary-hover">
          {busy ? 'Salvando…' : 'Salvar senha nova'}
        </Button>
      </form>
    </div>
  );
}
