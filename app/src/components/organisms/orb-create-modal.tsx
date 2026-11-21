import * as React from "react";
import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { X, Loader2 } from "lucide-react";
import { Badge } from "@/components/atoms/badge";
import type { CreateOrbDto } from "@/types/orb";
import { useThreadRegistry } from "@/api/hooks/use-thread-registry";

interface OrbCreateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: CreateOrbDto & { dex_registry_id?: string | null }) => void;
  sectorId: number;
  isCreating?: boolean;
}

function OrbCreateModal({
  open,
  onOpenChange,
  onSubmit,
  sectorId,
  isCreating,
}: OrbCreateModalProps) {
  const [name, setName] = useState("");
  const [networkThreadRegistryId, setNetworkThreadRegistryId] = useState<string>("");

  // 9.1b P2: the old marketplace pick lists the INSTALLED releases; the pick
  // is what the host wants as `network`. The old asset/weight selection had
  // no twin and is cut (listed in the P2 report); the old dex attach is 9.2d's.
  const { data: networkThreads, isLoading: isLoadingThreads } = useThreadRegistry();

  const handleSubmit = () => {
    const data: CreateOrbDto & { dex_registry_id?: string | null } = {
      sectorId,
      sector_id: sectorId,
      name,
      network: networkThreadRegistryId,
      /*The old dex attach has no new-host twin (9.2d owns it); the modal
         sends no dex id. The `dex_registry_id` field exists in the prop type
         for the callers that pass it; the create no longer uses it. */
      dex_registry_id: undefined as unknown as string | null,
    };

    onSubmit(data);

    // Reset form
    setName("");
    setNetworkThreadRegistryId("");
  };

  const isValid = name.trim() !== "" && networkThreadRegistryId !== "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>Create New Orb</DialogTitle>
          <DialogDescription>
            Set up a new trading orb with a network and name.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Name Input */}
          <div className="space-y-2">
            <Label htmlFor="name">Orb Name</Label>
            <Input
              id="name"
              placeholder="e.g., Ethereum L1 DeFi, Solana Jupiter"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          {/* Network Thread Selection */}
          <div className="space-y-2">
            <Label htmlFor="network-thread">Network Infrastructure</Label>
            {isLoadingThreads ? (
              <div className="flex items-center justify-center p-3 border rounded-md">
                <Loader2 className="size-4 animate-spin mr-2" />
                <span className="text-sm text-muted-foreground">
                  Loading available networks...
                </span>
              </div>
            ) : (
              <Select
                value={networkThreadRegistryId}
                onValueChange={setNetworkThreadRegistryId}
              >
                <SelectTrigger id="network-thread">
                  <SelectValue placeholder="Select network infrastructure" />
                </SelectTrigger>
                <SelectContent>
                  {networkThreads?.map((thread) => (
                    <SelectItem key={thread.hash} value={thread.name}>
                      <div className="flex flex-col">
                        <span>{thread.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {thread.kind} • {thread.state}
                        </span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isCreating}
          >
            Cancel
          </Button>
          <Button type="button" onClick={handleSubmit} disabled={!isValid || isCreating}>
            {isCreating ? (
              <>
                <Loader2 className="size-4 mr-2 animate-spin" />
                Creating...
              </>
            ) : (
              "Create Orb"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { OrbCreateModal };
