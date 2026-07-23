import { AuthCenterPanel } from "@/components/settings/AuthCenterPanel";

/**
 * Primary account-management feature. The composed panel intentionally keeps
 * generic imported accounts separate from provider-bound OAuth selection.
 */
export function AccountsPage() {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-6">
      <div className="flex-1 overflow-y-auto overflow-x-hidden pb-12 pt-4">
        <AuthCenterPanel />
      </div>
    </div>
  );
}
