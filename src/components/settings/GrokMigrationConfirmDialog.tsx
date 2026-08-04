import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { HardDrive } from "lucide-react";
import { useTranslation } from "react-i18next";

interface GrokMigrationConfirmDialogProps {
  isOpen: boolean;
  action: "install" | "update" | "migrate";
  toolName: string;
  targetPath: string;
  sourcePath: string;
  destinationPath: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function GrokMigrationConfirmDialog({
  isOpen,
  action,
  toolName,
  targetPath,
  sourcePath,
  destinationPath,
  onConfirm,
  onCancel,
}: GrokMigrationConfirmDialogProps) {
  const { t } = useTranslation();

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="max-w-md" zIndex="alert">
        <DialogHeader className="space-y-2 border-b-0 bg-transparent pb-0">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <HardDrive className="h-5 w-5 text-blue-500" />
            {toolName} {t("settings.storageMigration.migrate")}
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed" />
        </DialogHeader>

        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{sourcePath}</p>
          <p>{destinationPath}</p>
          <p>{t("settings.storageMigration.target", { path: targetPath })}</p>
          <p>{t("settings.storageMigration.safety")}</p>
        </div>

        <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
          <Button variant="outline" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button onClick={onConfirm}>
            {t(
              action === "install"
                ? "settings.storageMigration.install"
                : action === "update"
                  ? "settings.storageMigration.update"
                  : "settings.storageMigration.migrate",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
