import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import type { TranslationKey } from "@/i18n";

interface DeleteSessionDialogProps {
  open: boolean;
  deleting: boolean;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteSessionDialog({ open, deleting, t, onCancel, onConfirm }: DeleteSessionDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={(isOpen) => !isOpen && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('common.deleteConfirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('common.deleteConfirmDesc')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            className={cn("bg-destructive text-white hover:bg-destructive/90")}
            onClick={onConfirm}
            disabled={deleting}
          >
            {t('common.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
