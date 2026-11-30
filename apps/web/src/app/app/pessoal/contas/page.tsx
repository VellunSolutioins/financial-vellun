'use client';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { apiClient } from '@/lib/api-client';
import { useToast } from '@/components/ui/toast';
import { useConfirm } from '@/components/ui/confirm';
import { CURRENCY_REGEX, currencyToNumber, maskCurrency } from '@/lib/masks';
import { useAuth } from '@/contexts/auth-context';
import Link from 'next/link';
import { Star } from 'lucide-react';
import { useFinancialResources } from '@/hooks/useFinancialResources';
import { cn } from '@/lib/utils';

interface Account {
  id: string;
  name: string;
  type: string;
  currentBalance: number;
  initialBalance: number;
  currency: string;
  isActive: boolean;
}

/** Cartão de crédito não é conta: fica na tela de Cartões. */
const accountTypeLabels: Record<string, string> = {
  checking: 'Conta Corrente',
  savings: 'Poupança',
  cash: 'Dinheiro',
  digital_wallet: 'Carteira Digital',
  investment: 'Investimento',
  loan: 'Empréstimo/Financiamento',
  other: 'Outro',
};

const schema = z.object({
  name: z.string().min(1, 'Nome obrigatório'),
  type: z.enum(['checking', 'savings', 'cash', 'digital_wallet', 'investment', 'loan', 'other']),
  initialBalance: z.string().regex(CURRENCY_REGEX, 'Valor inválido').optional(),
});
type FormData = z.infer<typeof schema>;

function formatCurrency(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
}

export default function ContasPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { type: 'checking', initialBalance: '0,00' },
  });

  const { data: resources, refetch: refetchResources, setPreferred } = useFinancialResources();
  const preferredAccountId = resources?.preferredAccountId ?? null;

  const load = () =>
    apiClient
      .get<Account[]>('/accounts')
      .then(setAccounts)
      .catch(console.error)
      .finally(() => setLoading(false));

  /** Liga ou desliga a conta como padrão dos novos lançamentos. */
  const togglePreferred = async (acc: Account) => {
    const isPreferred = acc.id === preferredAccountId;
    try {
      await setPreferred(isPreferred ? null : { accountId: acc.id });
      toast.success(
        isPreferred
          ? 'Nenhuma conta ou cartão vem selecionado nos novos lançamentos.'
          : `"${acc.name}" vem selecionada nos novos lançamentos.`,
      );
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Erro ao definir o padrão dos lançamentos');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNew = () => {
    setEditing(null);
    reset({ type: 'checking', initialBalance: '0,00' });
    setModalOpen(true);
  };
  const openEdit = (a: Account) => {
    setEditing(a);
    reset({ name: a.name, type: a.type as FormData['type'] });
    setModalOpen(true);
  };

  const onSubmit = async (data: FormData) => {
    try {
      if (editing) {
        await apiClient.patch(`/accounts/${editing.id}`, { name: data.name, type: data.type });
        toast.success('Conta atualizada com sucesso.');
      } else {
        // Empréstimo: o valor informado é a dívida que já existia (saldo negativo).
        await apiClient.post(
          '/accounts',
          data.type === 'loan'
            ? {
                name: data.name,
                type: data.type,
                initialDebt: currencyToNumber(data.initialBalance ?? '0'),
              }
            : {
                name: data.name,
                type: data.type,
                initialBalance: currencyToNumber(data.initialBalance ?? '0'),
              },
        );
        toast.success('Conta criada com sucesso.');
      }
      setModalOpen(false);
      void load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar conta');
    }
  };

  const deactivate = async (id: string) => {
    const ok = await confirm({
      title: 'Desativar conta',
      description: 'Tem certeza que deseja desativar esta conta?',
      confirmText: 'Desativar',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await apiClient.delete(`/accounts/${id}`);
      toast.success('Conta desativada.');
      void load();
      // Conta desativada deixa de ser a preferencial.
      void refetchResources();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Erro ao desativar conta');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Contas</h1>
          {user?.profileType === 'individual' && (
            <p className="text-sm text-muted-foreground">
              Cartões de crédito ficam em{' '}
              <Link href="/app/pessoal/cartoes" className="font-medium underline">
                Cartões
              </Link>
              .
            </p>
          )}
        </div>
        <Button onClick={openNew}>+ Nova conta</Button>
      </div>

      {loading ? (
        <div className="text-muted-foreground">Carregando...</div>
      ) : accounts.length === 0 ? (
        <div className="text-muted-foreground">Nenhuma conta cadastrada.</div>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {accounts.map((acc) => (
            <Card key={acc.id}>
              <CardHeader className="pb-2">
                <CardTitle className="flex min-w-0 items-center gap-1.5 text-base">
                  <span className="truncate">{acc.name}</span>
                  {acc.id === preferredAccountId && (
                    <Star
                      className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400"
                      aria-label="Padrão nos lançamentos"
                    />
                  )}
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  {accountTypeLabels[acc.type] ?? acc.type}
                </p>
              </CardHeader>
              <CardContent>
                <p
                  className={`text-2xl font-bold ${Number(acc.currentBalance) >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}
                >
                  {formatCurrency(Number(acc.currentBalance))}
                </p>
                {acc.type === 'loan' && (
                  <p className="text-xs text-muted-foreground">
                    Saldo negativo = dívida. Receba o empréstimo e amortize com
                    &quot;Transferir&quot; em Lançamentos.
                  </p>
                )}
                {acc.type === 'investment' && (
                  <p className="text-xs text-muted-foreground">
                    Fora do saldo em contas do dashboard. Aporte e resgate são transferências;
                    rendimento é receita.
                  </p>
                )}
                <div className="flex flex-wrap gap-2 mt-4">
                  <Button size="sm" variant="outline" asChild>
                    <Link href={`/app/pessoal/contas/${acc.id}`}>Movimentações</Link>
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => openEdit(acc)}>
                    Editar
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => void deactivate(acc.id)}
                  >
                    Desativar
                  </Button>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className={cn(
                    'mt-2 h-8 px-2 text-xs',
                    acc.id === preferredAccountId &&
                      'font-medium text-amber-600 dark:text-amber-400',
                  )}
                  title={
                    acc.id === preferredAccountId
                      ? 'Deixar de usar como padrão'
                      : 'Vir selecionada em novos lançamentos'
                  }
                  onClick={() => void togglePreferred(acc)}
                >
                  <Star
                    className={cn(
                      'mr-1 h-3.5 w-3.5',
                      acc.id === preferredAccountId && 'fill-amber-400 text-amber-400',
                    )}
                  />
                  {acc.id === preferredAccountId ? 'Padrão nos lançamentos' : 'Usar como padrão'}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar conta' : 'Nova conta'}
      >
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1">
            <Label>Nome</Label>
            <Input placeholder="Ex: Nubank, Carteira..." {...register('name')} />
            {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
          </div>
          <div className="space-y-1">
            <Label>Tipo</Label>
            <Select {...register('type')}>
              {Object.entries(accountTypeLabels).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </div>
          {!editing && (
            <div className="space-y-1">
              <Label>{watch('type') === 'loan' ? 'Dívida atual (R$)' : 'Saldo inicial (R$)'}</Label>
              <Input
                inputMode="decimal"
                placeholder="0,00"
                {...register('initialBalance')}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                  const masked = maskCurrency(e.target.value);
                  e.target.value = masked;
                  setValue('initialBalance', masked, { shouldDirty: true });
                }}
              />
              {errors.initialBalance && (
                <p className="text-xs text-destructive">{errors.initialBalance.message}</p>
              )}
            </div>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={isSubmitting} className="flex-1">
              {isSubmitting ? 'Salvando...' : 'Salvar'}
            </Button>
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
