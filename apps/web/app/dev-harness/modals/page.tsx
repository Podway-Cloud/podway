"use client";
// Dev-only harness: one of each modal primitive, so e2e/modal-widths.spec.ts can check they cap their
// width on desktop (owner, #613: "Did you break other modals as well?").
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/use-confirm";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export default function Harness() {
  const { confirm, dialog } = useConfirm();
  const [legacy, setLegacy] = useState(false);
  const [info, setInfo] = useState(false);
  if (process.env.NODE_ENV === "production") return null;
  return (
    <main className="flex flex-wrap gap-2 p-6">
      {dialog}
      <Button variant="outline" onClick={() => void confirm({ title: "Delete #old-channel and its history?", message: "This cannot be undone.", confirmLabel: "Delete", destructive: true })}>
        useConfirm
      </Button>
      <Button variant="outline" onClick={() => setLegacy(true)}>Inline AlertDialog</Button>
      <Button variant="outline" onClick={() => setInfo(true)}>Dialog</Button>
      <AlertDialog open={legacy} onOpenChange={setLegacy}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Suspend podway ops?</AlertDialogTitle>
            <AlertDialogDescription>The pod stops. Its apps and agents stop until you resume it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction>Suspend</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={info} onOpenChange={setInfo}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Agentic behavior</DialogTitle>
            <DialogDescription>How the agents on this pod work while you are away.</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    </main>
  );
}
