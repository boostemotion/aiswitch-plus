/**
 * AIswitch+ 在内部使用合法的 semver build metadata，例如 `4.0.58+1`；
 * 界面和发布清单显示为沿用上游基座并追加修订位的 `4.0.58.1`。
 */
export function formatAppVersion(version: string): string {
  const normalized = version.trim().replace(/^v/i, "");
  const match = normalized.match(/^(\d+\.\d+\.\d+)\+(\d+)$/);
  return match ? `${match[1]}.${match[2]}` : normalized;
}
