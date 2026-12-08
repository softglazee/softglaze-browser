import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from '@/components/ui/Dialog.jsx';
import Button from '@/components/ui/Button.jsx';

// "Are you sure" step for anything a Tools page would change in a profile or the pool. Nothing is applied until
// the confirm button is pressed; Escape or Cancel leaves everything as it was.
export default function ConfirmDialog({ open, title, description, children, confirmLabel, busy, onConfirm, onCancel }) {
  const { t } = useTranslation('tools');
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onCancel(); }}>
      <DialogContent title={title} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children && <DialogBody className="space-y-3 text-sm">{children}</DialogBody>}
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>
          <Button size="sm" onClick={onConfirm} isLoading={busy}>{confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
