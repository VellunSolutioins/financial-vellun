'use client';
import { useState } from 'react';
import { BILLING_POLICY, CONTACT_EMAIL, formatDays } from '@financial-vellun/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/contexts/auth-context';
import { ApiClientError } from '@/lib/api-client';
import {
  type AccountDeletionPreview,
  deleteAccount,
  downloadMyData,
  getDeletionPreview,
} from '@/lib/privacy';

/** "1 conta", "2 contas": o resumo do modal tem de ler como gente, não como tabela. */
function count(n: number, one: string, many: string): string | null {
  if (n === 0) return null;
  return `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
}

/** O que sai junto com a conta, em frases curtas. Só o que existe. */
export function deletionSummary(preview: AccountDeletionPreview): string[] {
  const { willDelete: d, whatsapp: w } = preview;
  return [
    count(d.accounts, 'conta', 'contas'),
    count(d.creditCards, 'cartão', 'cartões'),
    count(d.transactions, 'lançamento', 'lançamentos'),
    count(d.categories, 'categoria', 'categorias'),
    count(d.contacts, 'contato', 'contatos'),
    count(d.notes, 'nota', 'notas'),
    w.contacts > 0 ? 'o vínculo do WhatsApp e as conversas com o assistente' : null,
  ].filter((line): line is string => line !== null);
}

/** A mensagem certa para o que deu errado, sem jargão. */
export function deletionErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.statusCode === 403) return 'Senha incorreta.';
    if (error.statusCode === 429)
      return 'Muitas tentativas. Espere alguns minutos e tente de novo.';
    if (error.statusCode === 409) {
      return 'Sua assinatura mudou enquanto excluíamos. Nada foi apagado: tente de novo.';
    }
    if (error.statusCode === 503) return error.message;
  }
  return 'Não foi possível excluir a conta agora. Nada foi apagado: tente de novo.';
}

/**
 * Exportar os dados e excluir a conta (LGPD). Fica em Minha Conta, onde quem está sem
 * assinatura também chega.
 */
export function PrivacyCard() {
  const toast = useToast();
  const { setUser } = useAuth();
  const [exporting, setExporting] = useState(false);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onExport = async () => {
    setExporting(true);
    try {
      await downloadMyData();
      toast.success('Arquivo baixado.');
    } catch (e: unknown) {
      toast.error(
        e instanceof ApiClientError && e.statusCode === 429
          ? 'Muitos pedidos. Espere alguns minutos e tente de novo.'
          : 'Não foi possível baixar seus dados agora.',
      );
    } finally {
      setExporting(false);
    }
  };

  const openDialog = () => {
    setOpen(true);
    setPassword('');
    setError(null);
    setPreview(null);
    setPreviewFailed(false);
    getDeletionPreview()
      .then(setPreview)
      .catch(() => setPreviewFailed(true));
  };

  const closeDialog = () => {
    // Com o pedido no ar, fechar não o cancela: melhor não deixar a pessoa sem resposta.
    if (!deleting) setOpen(false);
  };

  const onDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      await deleteAccount(password);
    } catch (e: unknown) {
      // Um 404 depois de um clique duplo: a primeira chamada já concluiu.
      if (!(e instanceof ApiClientError && e.statusCode === 404)) {
        setError(deletionErrorMessage(e));
        setDeleting(false);
        return;
      }
    }
    // Navegação completa, e não `router.push`: limpa de vez o estado do app e não corre
    // contra o redirecionamento que `setUser(null)` provoca (perderia o aviso do login).
    setUser(null);
    window.location.assign('/login?conta=excluida');
  };

  const summary = preview ? deletionSummary(preview) : [];
  const hasSubscription = (preview?.provider.liveSubscriptions ?? 0) > 0;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Privacidade e dados</CardTitle>
          <p className="text-xs text-muted-foreground">
            Leve uma cópia dos seus dados ou apague a conta quando quiser.
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <p className="text-sm font-medium">Baixar meus dados</p>
            <p className="text-sm text-muted-foreground">
              Um arquivo com os seus dados: cadastro, contas, lançamentos, contatos e assinatura.
            </p>
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={onExport}
              disabled={exporting}
            >
              {exporting ? 'Preparando...' : 'Baixar meus dados'}
            </Button>
          </div>

          <div className="space-y-2 border-t pt-6">
            <p className="text-sm font-medium text-destructive">Excluir minha conta</p>
            <p className="text-sm text-muted-foreground">
              Apaga a sua conta e tudo o que você registrou. Não dá para desfazer.
            </p>
            <Button
              type="button"
              variant="destructive"
              className="w-full sm:w-auto"
              onClick={openDialog}
            >
              Excluir minha conta
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={open} onClose={closeDialog} title="Excluir sua conta?">
        <div className="space-y-4 text-sm">
          {previewFailed ? (
            <p className="text-muted-foreground">
              Não conseguimos listar o que será apagado agora, mas você pode continuar.
            </p>
          ) : !preview ? (
            <p className="text-muted-foreground">Carregando...</p>
          ) : (
            <>
              {summary.length > 0 && (
                <div>
                  <p className="mb-1 font-medium">Vamos apagar:</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                    {summary.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
              {hasSubscription && (
                <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  <strong>Sua assinatura será cancelada agora</strong>, e o que sobrar do período já
                  pago não é devolvido. Quer desistir da compra nos primeiros{' '}
                  {formatDays(BILLING_POLICY.refundWindowDays)} e receber o valor de volta? Peça{' '}
                  <strong>antes</strong> de excluir, na tela de Assinatura ou em {CONTACT_EMAIL}.
                </p>
              )}
            </>
          )}
          <p className="text-xs text-muted-foreground">
            Os registros de cobrança ficam guardados, sem o seu nome, e-mail, documento ou telefone,
            pelo prazo que a lei exige.
          </p>

          <div className="space-y-1">
            <Label htmlFor="delete-account-password">Digite a sua senha para confirmar</Label>
            <PasswordInput
              id="delete-account-password"
              autoComplete="current-password"
              placeholder="Sua senha"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={deleting}
            />
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          {/* Mobile first: botões empilhados, o de cancelar embaixo; lado a lado no desktop. */}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={closeDialog} disabled={deleting}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={onDelete}
              disabled={deleting || password.length === 0}
            >
              {deleting ? 'Excluindo...' : 'Excluir minha conta'}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
