import { AuthCenterPanel } from "@/components/settings/AuthCenterPanel";

/** Keep the 3.18 top-level account entry while sharing the settings panel. */
export function AccountsPage() {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-6">
      <div className="flex-1 overflow-y-auto overflow-x-hidden pb-12 pt-4">
        <AuthCenterPanel />
      </div>
    </div>
  );
}
