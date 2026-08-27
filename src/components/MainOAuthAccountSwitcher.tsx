import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, Loader2, Plus, RefreshCw } from "lucide-react";
import { AntigravityIcon, CodexIcon } from "@/components/BrandIcons";
import { SubscriptionQuotaView } from "@/components/SubscriptionQuotaFooter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  useAntigravityOauthQuotaByAccountId,
  useCodexOauthQuotaByAccountId,
} from "@/lib/query/subscription";
import { useAntigravityOauth } from "@/components/providers/forms/hooks/useAntigravityOauth";
import { useCodexOauth } from "@/components/providers/forms/hooks/useCodexOauth";
import type { SubscriptionQuota } from "@/types/subscription";

interface MainOAuthAccountSwitcherProps {
  provider: "codex" | "antigravity";
}

interface AccountCardProps {
  account: {
    id: string;
    login: string;
    avatar_url: string | null;
    reauth_required?: boolean;
    requires_reauth?: boolean;
  };
  isCurrent: boolean;
  isBusy: boolean;
  onSelect: () => void;
  quota: SubscriptionQuota | undefined;
  quotaLoading: boolean;
  provider: "codex" | "antigravity";
  refetchQuota: () => void;
}

function AccountAvatar({
  account,
  provider,
}: Pick<AccountCardProps, "account" | "provider">) {
  const Icon = provider === "codex" ? CodexIcon : AntigravityIcon;

  if (account.avatar_url) {
    return (
      <img
        src={account.avatar_url}
        alt=""
        className="h-9 w-9 rounded-full border border-border object-cover"
      />
    );
  }

  return (
    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-muted">
      <Icon size={18} />
    </div>
  );
}

function AccountCard({
  account,
  isCurrent,
  isBusy,
  onSelect,
  quota,
  quotaLoading,
  provider,
  refetchQuota,
}: AccountCardProps) {
  const { t } = useTranslation();
  const unavailable = Boolean(account.requires_reauth || account.reauth_required);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!unavailable && !isCurrent) onSelect();
  };

  return (
    <div
      role="button"
      tabIndex={unavailable ? -1 : 0}
      aria-disabled={unavailable}
      onClick={() => !unavailable && !isCurrent && onSelect()}
      onKeyDown={handleKeyDown}
      className={cn(
        "group flex min-h-[11rem] flex-col rounded-xl border bg-card p-4 text-left transition-colors",
        unavailable
          ? "cursor-default border-amber-500/40 bg-amber-500/5"
          : "cursor-pointer hover:border-primary/70 hover:bg-muted/20",
        isCurrent && "border-primary bg-primary/5 shadow-sm shadow-primary/10",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <AccountAvatar account={account} provider={provider} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-semibold">{account.login}</p>
              {isCurrent && (
                <Badge className="shrink-0 gap-1 bg-primary text-[10px]">
                  <Check className="h-3 w-3" />
                  {t("oauthAccount.inUse", "使用中")}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {unavailable
                ? t("oauthAccount.reauthRequired", "需要重新认证")
                : isCurrent
                  ? t("oauthAccount.current", "当前账号")
                  : t("oauthAccount.clickToSwitch", "点击切换账号")}
            </p>
          </div>
        </div>
        {unavailable && (
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
        )}
      </div>

      <div className="mt-auto pt-4">
        {quotaLoading && !quota ? (
          <div className="flex h-10 items-center justify-center rounded-lg border border-border-default bg-muted/20">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <SubscriptionQuotaView
            quota={quota}
            loading={quotaLoading}
            refetch={refetchQuota}
            appIdForExpiredHint={provider === "codex" ? "codex_oauth" : "agy"}
            inline={false}
          />
        )}
      </div>

      <div className="mt-3 flex items-center justify-end border-t border-border/60 pt-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={(event) => {
            event.stopPropagation();
            refetchQuota();
          }}
          disabled={quotaLoading || isBusy}
          title={t("subscription.refresh", "刷新额度")}
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", quotaLoading && "animate-spin")}
          />
          {t("subscription.refresh", "刷新额度")}
        </Button>
      </div>
    </div>
  );
}

function AddAccountCard({
  provider,
  onAdd,
  isAdding,
}: {
  provider: "codex" | "antigravity";
  onAdd: () => void;
  isAdding: boolean;
}) {
  const { t } = useTranslation();
  const Icon = provider === "codex" ? CodexIcon : AntigravityIcon;
  const label =
    provider === "codex"
      ? t("codexOauth.addAnotherAccount", "添加 ChatGPT 账号")
      : t("agyOauth.addAccount", "添加 agy 账号");

  return (
    <button
      type="button"
      onClick={onAdd}
      disabled={isAdding}
      className="flex min-h-[11rem] flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card p-4 text-center transition-colors hover:border-primary/70 hover:bg-muted/20 disabled:cursor-wait disabled:opacity-60"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-muted">
        {isAdding ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : (
          <Icon size={19} />
        )}
      </span>
      <span className="mt-3 flex items-center gap-1.5 text-sm font-medium">
        <Plus className="h-4 w-4" />
        {label}
      </span>
      <span className="mt-1 text-xs text-muted-foreground">
        {t("oauthAccount.addHint", "添加并管理另一个账号")}
      </span>
    </button>
  );
}

function OAuthAccountsHeader({
  provider,
  count,
}: {
  provider: "codex" | "antigravity";
  count: number;
}) {
  const { t } = useTranslation();
  const Icon = provider === "codex" ? CodexIcon : AntigravityIcon;
  const name =
    provider === "codex" ? "ChatGPT / Codex" : "agy / Google Antigravity";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <Icon size={18} />
        <h3 className="text-sm font-semibold">{name}</h3>
        <Badge variant="secondary" className="text-[10px]">
          {t("oauthAccount.accountCount", {
            count,
            defaultValue: `${count} 个账号`,
          })}
        </Badge>
      </div>
      <span className="text-xs text-muted-foreground">
        {t("oauthAccount.switchHint", "点击账号卡片即可切换")}
      </span>
    </div>
  );
}

function CodexAccountCard({
  account,
  isCurrent,
  isBusy,
  onSelect,
}: {
  account: AccountCardProps["account"];
  isCurrent: boolean;
  isBusy: boolean;
  onSelect: () => void;
}) {
  const quota = useCodexOauthQuotaByAccountId(account.id, {
    enabled: true,
    autoQuery: isCurrent,
  });

  return (
    <AccountCard
      account={account}
      isCurrent={isCurrent}
      isBusy={isBusy}
      onSelect={onSelect}
      quota={quota.data}
      quotaLoading={quota.isFetching}
      provider="codex"
      refetchQuota={quota.refetch}
    />
  );
}

function CodexAccountCards() {
  const codex = useCodexOauth();

  return (
    <>
      <OAuthAccountsHeader provider="codex" count={codex.accounts.length} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {codex.accounts.map((account) => (
          <CodexAccountCard
            key={account.id}
            account={account}
            isCurrent={codex.defaultAccountId === account.id}
            isBusy={codex.isSettingDefaultAccount}
            onSelect={() => codex.setDefaultAccount(account.id)}
          />
        ))}
        <AddAccountCard
          provider="codex"
          onAdd={codex.addAccount}
          isAdding={codex.isAddingAccount}
        />
      </div>
    </>
  );
}

function AntigravityAccountCard({
  account,
  isCurrent,
  isBusy,
  onSelect,
}: {
  account: AccountCardProps["account"];
  isCurrent: boolean;
  isBusy: boolean;
  onSelect: () => void;
}) {
  const quota = useAntigravityOauthQuotaByAccountId(account.id, {
    enabled: true,
    autoQuery: isCurrent,
  });

  return (
    <AccountCard
      account={account}
      isCurrent={isCurrent}
      isBusy={isBusy}
      onSelect={onSelect}
      quota={quota.data}
      quotaLoading={quota.isFetching}
      provider="antigravity"
      refetchQuota={quota.refetch}
    />
  );
}

function AntigravityAccountCards() {
  const antigravity = useAntigravityOauth();

  return (
    <>
      <OAuthAccountsHeader
        provider="antigravity"
        count={antigravity.accounts.length}
      />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {antigravity.accounts.map((account) => (
          <AntigravityAccountCard
            key={account.id}
            account={account}
            isCurrent={antigravity.defaultAccountId === account.id}
            isBusy={antigravity.isSettingDefaultAccount}
            onSelect={() => antigravity.setDefaultAccount(account.id)}
          />
        ))}
        <AddAccountCard
          provider="antigravity"
          onAdd={antigravity.addAccount}
          isAdding={antigravity.isAddingAccount}
        />
      </div>
    </>
  );
}

/** 主界面 OAuth 账号卡片：每个账号独立展示，点击卡片切换默认账号。 */
export function MainOAuthAccountSwitcher({
  provider,
}: MainOAuthAccountSwitcherProps) {
  return (
    <section className="space-y-3 rounded-xl border border-border/60 bg-card/40 p-4">
      {provider === "codex" ? (
        <CodexAccountCards />
      ) : (
        <AntigravityAccountCards />
      )}
    </section>
  );
}
