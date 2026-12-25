/**
 * AIswitch+ 自身版本为标准三段 SemVer（如 `4.0.59`），原样显示。
 * 仅为兼容旧客户端，历史 build metadata 版本（如 `4.0.58+1`）仍显示为
 * 沿用上游基座并追加修订位的 `4.0.58.1`。
 */
export function formatAppVersion(version: string): string {
  const normalized = version.trim().replace(/^v/i, "");
  const match = normalized.match(/^(\d+\.\d+\.\d+)\+(\d+)$/);
  return match ? `${match[1]}.${match[2]}` : normalized;
}
