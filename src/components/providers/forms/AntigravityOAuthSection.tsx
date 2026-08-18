import React from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Loader2,
  LogOut,
  Plus,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAntigravityOauth } from "./hooks/useAntigravityOauth";

interface AntigravityOAuthSectionProps {
  className?: string;
  selectedAccountId?: string | null;
  onAccountSelect?: (accountId: string | null) => void;
}

export const AntigravityOAuthSection: React.FC<
  AntigravityOAuthSectionProps
> = ({ className, selectedAccountId, onAccountSelect }) => {
  const { t } = useTranslation();
  const {
    accounts,
    defaultAccountId,
    hasAnyAccount,
    isAuthenticated,
    loginState,
    error,
    isWaiting,
    isAddingAccount,
    isRemovingAccount,
    isSettingDefaultAccount,
    addAccount,
    cancelLogin,
    removeAccount,
    setDefaultAccount,
    logout,
  } = useAntigravityOauth();

  const handleRemove = (accountId: string, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    removeAccount(accountId);
    if (selectedAccountId === accountId) onAccountSelect?.(null);
  };

  const accountSelectionValue = onAccountSelect
    ? selectedAccountId || "none"
    : defaultAccountId || "none";
  const showAccountSelection = Boolean(onAccountSelect);

  const handleAccountSelect = (value: string) => {
    if (onAccountSelect) {
      onAccountSelect(value === "none" ? null : value);
    } else if (value !== "none" && value !== defaultAccountId) {
      setDefaultAccount(value);
    }
  };

  return (
    <div className={`space-y-4 ${className ?? ""}`}>
      <div className="flex items-center justify-between">
        <Label>{t("agyOauth.authStatus", "agy Google 认证")}</Label>
        <Badge
          variant={isAuthenticated ? "default" : "secondary"}
          className={isAuthenticated ? "bg-green-500 hover:bg-green-600" : ""}
        >
          {isAuthenticated
            ? t("agyOauth.accountCount", {
                count: accounts.filter((account) => !account.requires_reauth)
                  .length,
                defaultValue: `${accounts.length} 个账号`,
              })
            : hasAnyAccount
              ? t("agyOauth.reauthRequired", "需要重新登录")
              : t("agyOauth.notAuthenticated", "未认证")}
        </Badge>
      </div>

      {showAccountSelection && accounts.length > 0 && (
        <div className="space-y-2">
          <Label className="text-sm text-muted-foreground">
            {t("agyOauth.selectAccount", "选择 agy 账号")}
          </Label>
          <Select
            value={accountSelectionValue}
            onValueChange={handleAccountSelect}
          >
            <SelectTrigger>
              <SelectValue
                placeholder={t(
                  "agyOauth.selectAccountPlaceholder",
                  "选择 agy 账号",
                )}
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">
                {t("agyOauth.useDefaultAccount", "使用默认账号")}
              </SelectItem>
              {accounts.map((account) => (
                <SelectItem
                  key={account.id}
                  value={account.id}
                  disabled={account.requires_reauth}
                >
                  <span className="flex items-center gap-2">
                    {account.requires_reauth ? (
                      <AlertTriangle className="h-4 w-4 text-amber-500" />
                    ) : (
                      <User className="h-4 w-4 text-muted-foreground" />
                    )}
                    {account.login}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {hasAnyAccount && (
        <div className="space-y-2">
          <Label className="text-sm text-muted-foreground">
            {t("agyOauth.accounts", "agy 账号")}
          </Label>
          <div className="space-y-1">
            {accounts.map((account) => (
              <div
                key={account.id}
                className="rounded-md border bg-muted/30 p-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex min-w-0 items-center gap-2">
                    {account.requires_reauth ? (
                      <AlertTriangle className="h-5 w-5 shrink-0 text-amber-500" />
                    ) : (
                      <User className="h-5 w-5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate text-sm font-medium">
                      {account.login}
                    </span>
                    {defaultAccountId === account.id && (
                      <Badge variant="secondary" className="text-xs">
                        {t("agyOauth.defaultAccount", "默认")}
                      </Badge>
                    )}
                    {account.requires_reauth && (
                      <Badge
                        variant="outline"
                        className="border-amber-500 text-xs text-amber-600"
                      >
                        {t("agyOauth.expired", "凭据已失效")}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {!account.requires_reauth &&
                      defaultAccountId !== account.id && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          disabled={isSettingDefaultAccount}
                          onClick={() => setDefaultAccount(account.id)}
                        >
                          {t("agyOauth.setAsDefault", "设为默认")}
                        </Button>
                      )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-red-500"
                      disabled={isRemovingAccount}
                      onClick={(event) => handleRemove(account.id, event)}
                      title={t("agyOauth.removeAccount", "移除账号")}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!isWaiting && loginState !== "error" && (
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={isAddingAccount}
          onClick={addAccount}
        >
          {hasAnyAccount ? (
            <Plus className="mr-2 h-4 w-4" />
          ) : (
            <Sparkles className="mr-2 h-4 w-4" />
          )}
          {hasAnyAccount
            ? t("agyOauth.addAccount", "添加 agy 账号")
            : t("agyOauth.login", "使用 Google 登录 agy")}
        </Button>
      )}

      {isWaiting && (
        <div className="space-y-3 rounded-lg border bg-muted/50 p-4">
          <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("agyOauth.waitingForAuth", "等待 Google 授权完成...")}
          </div>
          <p className="text-center text-xs text-muted-foreground">
            {t(
              "agyOauth.browserHint",
              "请在浏览器中完成 Google 登录，完成后返回此窗口。",
            )}
          </p>
          <div className="text-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void cancelLogin()}
            >
              {t("common.cancel", "取消")}
            </Button>
          </div>
        </div>
      )}

      {loginState === "error" && error && (
        <div className="space-y-2">
          <p className="text-sm text-red-500">{error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addAccount}
          >
            {t("agyOauth.retry", "重试")}
          </Button>
        </div>
      )}

      {hasAnyAccount && (
        <Button
          type="button"
          variant="outline"
          className="w-full text-red-500 hover:text-red-600"
          onClick={logout}
        >
          <LogOut className="mr-2 h-4 w-4" />
          {t("agyOauth.logoutAll", "移除所有 agy 账号")}
        </Button>
      )}
    </div>
  );
};

export default AntigravityOAuthSection;
