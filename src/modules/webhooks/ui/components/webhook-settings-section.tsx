"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCwIcon,
  ShieldAlertIcon,
  Trash2Icon,
  WebhookIcon,
} from "lucide-react";

import { useTRPC } from "@/trpc/client";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

import {
  isValidHttpsWebhookUrlSyntax,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_EVENT_CATALOG,
  WEBHOOK_EVENT_TYPES,
  type WebhookDeliveryStatus,
  type WebhookEventType,
} from "../../schemas";

interface SubscriptionFormState {
  id?: string;
  name: string;
  url: string;
  events: WebhookEventType[];
  includeTranscript: boolean;
}

interface SecretRevealState {
  title: string;
  description: string;
  secret: string;
  version: number;
}

const DEFAULT_SELECTED_EVENTS: WebhookEventType[] = [
  "meeting.started",
  "meeting.ended",
  "meeting.completed",
  "meeting.failed",
  "task.created",
  "task.completed",
];

function getDeliveryStatusBadgeVariant(
  status: string
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "succeeded":
      return "default";
    case "failed":
      return "destructive";
    case "retrying":
    case "delivering":
    case "pending":
      return "secondary";
    default:
      return "outline";
  }
}

export const WebhookSettingsSection = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [formOpen, setFormOpen] = useState(false);
  const [formState, setFormState] = useState<SubscriptionFormState>({
    name: "",
    url: "",
    events: DEFAULT_SELECTED_EVENTS,
    includeTranscript: false,
  });

  const [secretReveal, setSecretReveal] = useState<SecretRevealState | null>(
    null
  );
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [rotateTargetId, setRotateTargetId] = useState<string | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);

  const [selectedSubscriptionFilter, setSelectedSubscriptionFilter] =
    useState<string>("all");
  const [selectedStatusFilter, setSelectedStatusFilter] =
    useState<string>("all");

  const subscriptionsQuery = useQuery(
    trpc.webhooks.listSubscriptions.queryOptions()
  );

  const deliveriesQuery = useQuery(
    trpc.webhooks.listDeliveries.queryOptions({
      subscriptionId:
        selectedSubscriptionFilter === "all"
          ? undefined
          : selectedSubscriptionFilter,
      status:
        selectedStatusFilter === "all"
          ? undefined
          : (selectedStatusFilter as WebhookDeliveryStatus),
      limit: 50,
    })
  );

  const invalidateWebhooks = async () => {
    await Promise.all([
      queryClient.invalidateQueries(
        trpc.webhooks.listSubscriptions.queryFilter()
      ),
      queryClient.invalidateQueries(trpc.webhooks.listDeliveries.queryFilter()),
    ]);
  };

  const createMutation = useMutation(
    trpc.webhooks.createSubscription.mutationOptions({
      onSuccess: async (data) => {
        setFormOpen(false);
        setCopiedSecret(false);
        setSecretReveal({
          title: "Webhook Signing Secret",
          description:
            "Copy this secret now. For your security, it will never be displayed again.",
          secret: data.secret,
          version: data.subscription.secretVersion ?? 1,
        });
        toast.success("Webhook subscription created.");
        await invalidateWebhooks();
      },
      onError: (err) => {
        toast.error(err.message || "Failed to create webhook subscription.");
      },
    })
  );

  const updateMutation = useMutation(
    trpc.webhooks.updateSubscription.mutationOptions({
      onSuccess: async () => {
        setFormOpen(false);
        toast.success("Webhook subscription updated.");
        await invalidateWebhooks();
      },
      onError: (err) => {
        toast.error(err.message || "Failed to update webhook subscription.");
      },
    })
  );

  const toggleActiveMutation = useMutation(
    trpc.webhooks.updateSubscription.mutationOptions({
      onSuccess: async (updated) => {
        toast.success(
          updated.active
            ? "Webhook subscription enabled."
            : "Webhook subscription paused."
        );
        await invalidateWebhooks();
      },
      onError: (err) => {
        toast.error(err.message || "Failed to update subscription status.");
      },
    })
  );

  const rotateSecretMutation = useMutation(
    trpc.webhooks.rotateSecret.mutationOptions({
      onSuccess: async (data) => {
        setRotateTargetId(null);
        setCopiedSecret(false);
        setSecretReveal({
          title: "New Signing Secret Generated",
          description:
            "The previous signing secret has been revoked immediately. Update your receiver with this new secret.",
          secret: data.secret,
          version: data.version,
        });
        toast.success("Signing secret rotated.");
        await invalidateWebhooks();
      },
      onError: (err) => {
        toast.error(err.message || "Failed to rotate signing secret.");
      },
    })
  );

  const deleteMutation = useMutation(
    trpc.webhooks.deleteSubscription.mutationOptions({
      onSuccess: async () => {
        setDeleteTargetId(null);
        toast.success("Webhook subscription deleted.");
        await invalidateWebhooks();
      },
      onError: (err) => {
        toast.error(err.message || "Failed to delete webhook subscription.");
      },
    })
  );

  const retryDeliveryMutation = useMutation(
    trpc.webhooks.retryDelivery.mutationOptions({
      onSuccess: async () => {
        toast.success("Delivery retry queued.");
        await invalidateWebhooks();
      },
      onError: (err) => {
        toast.error(err.message || "Failed to retry delivery.");
      },
    })
  );

  const openCreateDialog = () => {
    setFormState({
      name: "",
      url: "",
      events: DEFAULT_SELECTED_EVENTS,
      includeTranscript: false,
    });
    setFormOpen(true);
  };

  const openEditDialog = (sub: {
    id: string;
    name: string;
    url: string;
    events: string[];
    includeTranscript: boolean;
  }) => {
    const validEvents = sub.events.filter((ev): ev is WebhookEventType =>
      (WEBHOOK_EVENT_TYPES as readonly string[]).includes(ev)
    );
    setFormState({
      id: sub.id,
      name: sub.name,
      url: sub.url,
      events: validEvents.length > 0 ? validEvents : DEFAULT_SELECTED_EVENTS,
      includeTranscript: sub.includeTranscript,
    });
    setFormOpen(true);
  };

  const toggleEventSelection = (eventType: WebhookEventType, checked: boolean) => {
    setFormState((prev) => {
      const next = checked
        ? [...new Set([...prev.events, eventType])]
        : prev.events.filter((e) => e !== eventType);
      return { ...prev, events: next };
    });
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = formState.name.trim();
    const trimmedUrl = formState.url.trim();

    if (!trimmedName) {
      toast.error("Endpoint name is required.");
      return;
    }
    if (!isValidHttpsWebhookUrlSyntax(trimmedUrl)) {
      toast.error(
        "Webhook endpoint must be a valid HTTPS URL without embedded credentials."
      );
      return;
    }
    if (formState.events.length === 0) {
      toast.error("Select at least one event type.");
      return;
    }

    if (formState.id) {
      updateMutation.mutate({
        id: formState.id,
        name: trimmedName,
        url: trimmedUrl,
        events: formState.events,
        includeTranscript: formState.includeTranscript,
      });
    } else {
      createMutation.mutate({
        name: trimmedName,
        url: trimmedUrl,
        events: formState.events,
        includeTranscript: formState.includeTranscript,
      });
    }
  };

  const handleCopySecret = async () => {
    if (!secretReveal) return;
    try {
      await navigator.clipboard.writeText(secretReveal.secret);
      setCopiedSecret(true);
      toast.success("Signing secret copied to clipboard.");
    } catch {
      toast.error("Unable to copy secret. Please copy it manually.");
    }
  };

  const isSaving = createMutation.isPending || updateMutation.isPending;
  const subscriptions = subscriptionsQuery.data ?? [];
  const deliveries = deliveriesQuery.data ?? [];

  const meetingEvents = WEBHOOK_EVENT_CATALOG.filter(
    (item) => item.category === "meeting"
  );
  const taskEvents = WEBHOOK_EVENT_CATALOG.filter(
    (item) => item.category === "task"
  );

  return (
    <>
      {/* Webhook Subscriptions Management */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg">
              <WebhookIcon className="size-4" />
              Webhook Subscriptions
            </CardTitle>
            <CardDescription>
              Send signed HTTPS notifications for meeting lifecycle and task
              events. Transcript content is redacted unless explicitly opted in.
            </CardDescription>
          </div>
          <Button size="sm" onClick={openCreateDialog}>
            <PlusIcon className="size-4" />
            Add Endpoint
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {subscriptionsQuery.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : subscriptionsQuery.isError ? (
            <p className="text-sm text-destructive">
              Unable to load webhook subscriptions.
            </p>
          ) : subscriptions.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center space-y-2">
              <p className="text-sm font-medium">No webhook endpoints yet</p>
              <p className="text-xs text-muted-foreground">
                Register an HTTPS endpoint to receive signed JSON payloads for
                meeting and task events.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {subscriptions.map((sub) => (
                <div
                  key={sub.id}
                  className="rounded-lg border p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-medium">{sub.name}</p>
                        <Badge variant={sub.active ? "default" : "secondary"}>
                          {sub.active ? "Active" : "Paused"}
                        </Badge>
                        <Badge variant="outline">
                          {sub.includeTranscript
                            ? "Transcripts included"
                            : "Transcripts redacted"}
                        </Badge>
                      </div>
                      <p className="text-xs font-mono text-muted-foreground break-all">
                        {sub.url}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <Switch
                        checked={sub.active}
                        onCheckedChange={(checked) =>
                          toggleActiveMutation.mutate({
                            id: sub.id,
                            active: checked,
                          })
                        }
                        disabled={toggleActiveMutation.isPending}
                        aria-label={`Toggle ${sub.name} webhook endpoint`}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openEditDialog(sub)}
                        aria-label={`Edit ${sub.name}`}
                      >
                        <PencilIcon className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setRotateTargetId(sub.id)}
                        aria-label={`Rotate secret for ${sub.name}`}
                        title="Rotate signing secret"
                      >
                        <KeyRoundIcon className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTargetId(sub.id)}
                        aria-label={`Delete ${sub.name}`}
                      >
                        <Trash2Icon className="size-4 text-destructive" />
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {sub.events.map((eventName) => (
                      <Badge
                        key={eventName}
                        variant="secondary"
                        className="font-mono text-[11px]"
                      >
                        {eventName}
                      </Badge>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground pt-1 border-t">
                    <div className="flex items-center gap-2">
                      <span>Signing secret:</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono">
                        {sub.secretPrefix ?? "Unavailable"}
                      </code>
                      {sub.secretVersion !== null && (
                        <span>v{sub.secretVersion}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <span>{sub.deliveryStats.succeeded} succeeded</span>
                      <span>{sub.deliveryStats.failed} failed</span>
                      <span>{sub.deliveryStats.pending} queued</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Webhook Delivery Log */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div>
            <CardTitle className="text-lg">Webhook Deliveries</CardTitle>
            <CardDescription>
              Inspect delivery attempts, HTTP status metadata, and retry failed
              deliveries using the same idempotency key.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => deliveriesQuery.refetch()}
            disabled={deliveriesQuery.isFetching}
          >
            <RefreshCwIcon
              className={`size-4 ${
                deliveriesQuery.isFetching ? "animate-spin" : ""
              }`}
            />
            Refresh
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <Select
              value={selectedSubscriptionFilter}
              onValueChange={setSelectedSubscriptionFilter}
            >
              <SelectTrigger className="w-56">
                <SelectValue placeholder="Filter by endpoint" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All endpoints</SelectItem>
                {subscriptions.map((sub) => (
                  <SelectItem key={sub.id} value={sub.id}>
                    {sub.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={selectedStatusFilter}
              onValueChange={setSelectedStatusFilter}
            >
              <SelectTrigger className="w-44">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {WEBHOOK_DELIVERY_STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {status}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {deliveriesQuery.isPending ? (
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : deliveriesQuery.isError ? (
            <p className="text-sm text-destructive">
              Unable to load webhook deliveries.
            </p>
          ) : deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No webhook deliveries recorded for the current filter.
            </p>
          ) : (
            <div className="space-y-2.5">
              {deliveries.map((delivery) => {
                const canRetry =
                  (delivery.status === "failed" ||
                    delivery.status === "cancelled") &&
                  !delivery.subscriptionDeleted &&
                  delivery.subscriptionActive;

                return (
                  <div
                    key={delivery.id}
                    className="rounded-lg border p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge
                          variant={getDeliveryStatusBadgeVariant(
                            delivery.status
                          )}
                        >
                          {delivery.status}
                        </Badge>
                        <span className="font-mono text-xs font-medium">
                          {delivery.eventType}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          → {delivery.subscriptionName}
                          {delivery.subscriptionDeleted ? " (deleted)" : ""}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {delivery.responseStatus !== null && (
                          <Badge variant="outline" className="font-mono text-xs">
                            HTTP {delivery.responseStatus}
                          </Badge>
                        )}
                        <span className="text-xs text-muted-foreground">
                          Attempt {delivery.attemptCount}/{delivery.maxAttempts}
                        </span>
                        {canRetry && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              retryDeliveryMutation.mutate({ id: delivery.id })
                            }
                            disabled={retryDeliveryMutation.isPending}
                          >
                            <RotateCwIcon className="size-3.5" />
                            Retry
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="font-mono truncate max-w-xs" title={delivery.idempotencyKey}>
                        Key: {delivery.idempotencyKey}
                      </span>
                      {delivery.requestDurationMs !== null && (
                        <span>{delivery.requestDurationMs} ms</span>
                      )}
                      <span>
                        Created {new Date(delivery.createdAt).toLocaleString()}
                      </span>
                      {delivery.nextRetryAt && delivery.status === "retrying" && (
                        <span>
                          Next retry{" "}
                          {new Date(delivery.nextRetryAt).toLocaleTimeString()}
                        </span>
                      )}
                    </div>

                    {(delivery.errorMessage || delivery.responseBodyPreview) && (
                      <div className="rounded bg-muted/60 px-2.5 py-1.5 text-xs font-mono text-muted-foreground break-words">
                        {delivery.errorMessage && (
                          <p className="text-destructive">
                            {delivery.errorMessage}
                          </p>
                        )}
                        {delivery.responseBodyPreview && (
                          <p>{delivery.responseBodyPreview}</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Create / Edit Subscription Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {formState.id
                ? "Edit Webhook Endpoint"
                : "Register Webhook Endpoint"}
            </DialogTitle>
            <DialogDescription>
              Configure an HTTPS endpoint and select the meeting or task events
              to deliver.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleFormSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="webhook-name">Endpoint Name</Label>
              <Input
                id="webhook-name"
                value={formState.name}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, name: e.target.value }))
                }
                placeholder="e.g., CRM Sync"
                maxLength={100}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="webhook-url">HTTPS Endpoint URL</Label>
              <Input
                id="webhook-url"
                type="url"
                value={formState.url}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, url: e.target.value }))
                }
                placeholder="https://example.com/webhooks/integra"
              />
              <p className="text-xs text-muted-foreground">
                Must use HTTPS and resolve to a public IP address. Private,
                loopback, and metadata addresses are blocked.
              </p>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label>Subscribed Events</Label>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setFormState((prev) => ({
                        ...prev,
                        events: [...WEBHOOK_EVENT_TYPES],
                      }))
                    }
                  >
                    Select all
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setFormState((prev) => ({ ...prev, events: [] }))
                    }
                  >
                    Clear
                  </Button>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 rounded-lg border p-3">
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Meeting Lifecycle
                  </p>
                  {meetingEvents.map((ev) => (
                    <div key={ev.type} className="flex items-start gap-2">
                      <Checkbox
                        id={`event-${ev.type}`}
                        checked={formState.events.includes(ev.type)}
                        onCheckedChange={(checked) =>
                          toggleEventSelection(ev.type, checked === true)
                        }
                      />
                      <Label
                        htmlFor={`event-${ev.type}`}
                        className="text-xs font-normal leading-tight cursor-pointer"
                      >
                        <span className="font-mono block">{ev.type}</span>
                        <span className="text-muted-foreground">
                          {ev.label}
                        </span>
                      </Label>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Task Lifecycle
                  </p>
                  {taskEvents.map((ev) => (
                    <div key={ev.type} className="flex items-start gap-2">
                      <Checkbox
                        id={`event-${ev.type}`}
                        checked={formState.events.includes(ev.type)}
                        onCheckedChange={(checked) =>
                          toggleEventSelection(ev.type, checked === true)
                        }
                      />
                      <Label
                        htmlFor={`event-${ev.type}`}
                        className="text-xs font-normal leading-tight cursor-pointer"
                      >
                        <span className="font-mono block">{ev.type}</span>
                        <span className="text-muted-foreground">
                          {ev.label}
                        </span>
                      </Label>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-lg border p-3 bg-muted/30">
              <Checkbox
                id="webhook-include-transcript"
                checked={formState.includeTranscript}
                onCheckedChange={(checked) =>
                  setFormState((prev) => ({
                    ...prev,
                    includeTranscript: checked === true,
                  }))
                }
              />
              <Label
                htmlFor="webhook-include-transcript"
                className="text-xs font-normal leading-relaxed cursor-pointer"
              >
                <span className="font-medium block">
                  Include transcript content &amp; URLs in webhook payloads
                </span>
                <span className="text-muted-foreground">
                  Disabled by default so verbatim transcript content is redacted
                  unless explicitly subscribed.
                </span>
              </Label>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setFormOpen(false)}
                disabled={isSaving}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSaving}>
                {isSaving && <Loader2Icon className="size-4 animate-spin" />}
                {formState.id ? "Save Changes" : "Create Endpoint"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-time Signing Secret Reveal Dialog */}
      <Dialog
        open={secretReveal !== null}
        onOpenChange={(open) => {
          if (!open) setSecretReveal(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlertIcon className="size-5 text-amber-500" />
              {secretReveal?.title}
            </DialogTitle>
            <DialogDescription>{secretReveal?.description}</DialogDescription>
          </DialogHeader>

          {secretReveal && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={secretReveal.secret}
                  className="font-mono text-xs"
                  aria-label="Webhook signing secret"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopySecret}
                >
                  {copiedSecret ? (
                    <CheckIcon className="size-4" />
                  ) : (
                    <CopyIcon className="size-4" />
                  )}
                  {copiedSecret ? "Copied" : "Copy"}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Verify deliveries using{" "}
                <code className="font-mono">X-Integra-Signature</code> (
                <code className="font-mono">t=&lt;ts&gt;,v1=&lt;hmac&gt;</code>)
                computed over <code className="font-mono">ts.rawBody</code> with
                HMAC-SHA256, and deduplicate using{" "}
                <code className="font-mono">X-Integra-Delivery</code>.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button onClick={() => setSecretReveal(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rotate Secret Confirmation */}
      <AlertDialog
        open={rotateTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setRotateTargetId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate signing secret?</AlertDialogTitle>
            <AlertDialogDescription>
              Rotating immediately revokes the current secret and cancels any
              queued retries signed with it. Future events will be signed with
              the new secret.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rotateSecretMutation.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (rotateTargetId) {
                  rotateSecretMutation.mutate({ id: rotateTargetId });
                }
              }}
              disabled={rotateSecretMutation.isPending}
            >
              {rotateSecretMutation.isPending && (
                <Loader2Icon className="size-4 animate-spin" />
              )}
              Rotate Secret
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Subscription Confirmation */}
      <AlertDialog
        open={deleteTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTargetId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete webhook endpoint?</AlertDialogTitle>
            <AlertDialogDescription>
              Deleting this subscription immediately revokes its signing secret
              and stops all future and queued webhook deliveries.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTargetId) {
                  deleteMutation.mutate({ id: deleteTargetId });
                }
              }}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending && (
                <Loader2Icon className="size-4 animate-spin" />
              )}
              Delete Endpoint
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
