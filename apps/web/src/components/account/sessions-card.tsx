'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Monitor, Smartphone } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useConfirm } from '@/components/ui/confirm';
import { Pagination } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/contexts/auth-context';
import { ApiClientError } from '@/lib/api-client';
import { type ActiveSession, listSessions, logoutAll, revokeSession } from '@/lib/auth';

const PAGE_SIZE = 10;

/** "Chrome no Windows", "Safari no iPhone"; sem dado, um nome genérico. */
export function deviceName(session: Pick<ActiveSession, 'browser' | 'os'>): string {
  if (session.browser && session.os) return `${session.browser} no ${session.os}`;
  return session.browser ?? session.os ?? 'Navegador não identificado';
}

/**
 * Quando o aparelho foi usado pela última vez. É aproximado: a sessão só
 * registra o uso ao se renovar, o que acontece a cada 15 min de uso.
 */
export function lastUseLabel(iso: string, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (minutes < 15) return 'Usado agora há pouco';
  if (minutes < 60) return `Usado há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Usado há ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Usado ontem';
  return `Usado há ${days} dias`;
}

/**
 * Aparelhos conectados à conta, com "Desconectar" em cada um e "Sair de todos".
 * O deste navegador aparece primeiro e não tem botão: ele sai por "Sair".
 */
export function SessionsCard() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { setUser } = useAuth();
  const [sessions, setSessions] = useState<ActiveSession[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  // Um conjunto: dá para desconectar outro aparelho com o primeiro pedido ainda no ar.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let alive = true;
    listSessions()
      .then((list) => {
        if (!alive) return;
        // O deste navegador primeiro; o resto, do uso mais recente ao mais antigo.
        setSessions([...list].sort((a, b) => Number(b.current) - Number(a.current)));
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  const totalPages = Math.max(1, Math.ceil((sessions?.length ?? 0) / PAGE_SIZE));
  // Desconectar o último item da última página não deixa a página vazia.
  const currentPage = Math.min(page, totalPages);
  const visible = sessions?.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE) ?? [];

  const setBusy = (id: string, busy: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });

  const onRevoke = async (session: ActiveSession) => {
    const ok = await confirm({
      title: 'Desconectar este aparelho?',
      description: `${deviceName(session)} vai precisar entrar de novo com e-mail e senha.`,
      confirmText: 'Desconectar',
      variant: 'destructive',
    });
    if (!ok) return;
    setBusy(session.id, true);
    try {
      await revokeSession(session.id);
      toast.success('Aparelho desconectado.');
    } catch (e: unknown) {
      // Já desconectado (por outro aparelho, ou a sessão venceu): some da lista do mesmo jeito.
      if (!(e instanceof ApiClientError && e.statusCode === 404)) {
        toast.error(e instanceof Error ? e.message : 'Não foi possível desconectar agora.');
        setBusy(session.id, false);
        return;
      }
    }
    // Sobre a lista mais recente: outra desconexão pode ter terminado no meio.
    setSessions((prev) => prev?.filter((s) => s.id !== session.id) ?? null);
    setBusy(session.id, false);
  };

  const onLogoutAll = async () => {
    const ok = await confirm({
      title: 'Sair de todos os dispositivos?',
      description:
        'Você será desconectado aqui e em qualquer outro navegador ou celular em que tenha entrado.',
      confirmText: 'Sair de todos',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await logoutAll();
      setUser(null);
      router.push('/login');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Erro ao encerrar as sessões');
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Aparelhos conectados</CardTitle>
        <p className="text-xs text-muted-foreground">
          Onde sua conta está aberta agora. Não reconhece algum? Desconecte e troque a senha.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <p className="text-sm text-muted-foreground">
            Não foi possível carregar os aparelhos agora.
          </p>
        ) : !sessions ? (
          <p className="text-sm text-muted-foreground">Carregando...</p>
        ) : (
          <ul className="divide-y rounded-md border" aria-label="Aparelhos conectados">
            {visible.map((session) => {
              const Icon = session.mobile ? Smartphone : Monitor;
              return (
                <li
                  key={session.id}
                  className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <Icon aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 text-sm">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                        <span className="break-words">{deviceName(session)}</span>
                        {session.current && <Badge variant="success">Este aparelho</Badge>}
                      </p>
                      <p className="text-muted-foreground">
                        {session.current ? 'Em uso agora' : lastUseLabel(session.lastUsedAt)}
                        {' · '}
                        {session.persistent
                          ? 'Conectado por até 30 dias'
                          : 'Sai ao fechar o navegador'}
                      </p>
                    </div>
                  </div>
                  {!session.current && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full shrink-0 sm:w-auto"
                      disabled={busyIds.has(session.id)}
                      onClick={() => void onRevoke(session)}
                    >
                      {busyIds.has(session.id) ? 'Desconectando...' : 'Desconectar'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {sessions && totalPages > 1 && (
          <Pagination
            page={currentPage}
            totalPages={totalPages}
            onPageChange={setPage}
            summary={`${sessions.length} aparelhos`}
          />
        )}

        <div className="space-y-2 border-t pt-4">
          <p className="text-xs text-muted-foreground">
            Perdeu um aparelho ou entrou num computador que não é seu? Saia de todos de uma vez,
            inclusive deste.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full sm:w-auto"
            onClick={() => void onLogoutAll()}
          >
            Sair de todos os dispositivos
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
