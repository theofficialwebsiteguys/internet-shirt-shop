import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AdminApi } from '../admin-api';
import { badgeClass, errorText, label, when } from '../admin-format';
import { AdminStatus, useAdminTitle } from '../admin-layout';
import type { DiagnosticResult, IntegrationStatus, JobRecord, LaunchChecklist, ListResponse, WebhookEventRecord } from '../admin-types';
import { Actions, Confirm, Notices } from '../admin-ui';

@Component({
  selector: 'app-admin-integrations',
  imports: [FormsModule, RouterLink],
  templateUrl: './integrations.html',
})
export class AdminIntegrations {
  private readonly api = inject(AdminApi);
  private readonly confirm = inject(Confirm);
  private readonly notices = inject(Notices);
  private readonly status = inject(AdminStatus);
  protected readonly actions = inject(Actions);

  protected readonly integrations = rxResource({ stream: () => this.api.get<IntegrationStatus>('/integrations') });
  protected readonly checklist = rxResource({ stream: () => this.api.get<LaunchChecklist>('/launch-checklist') });
  protected readonly deadJobs = rxResource({ stream: () => this.api.get<JobRecord[]>('/jobs', { status: 'dead' }) });
  protected readonly webhooks = rxResource({ stream: () => this.api.get<ListResponse<WebhookEventRecord>>('/webhook-events') });

  protected readonly i = computed(() => (this.integrations.hasValue() ? this.integrations.value() : null));
  protected readonly checks = computed(() => (this.checklist.hasValue() ? this.checklist.value() : null));
  protected readonly remaining = computed(() => this.checks()?.items.filter((c) => c.status !== 'ok').length ?? 0);

  protected readonly pauseReason = signal('');
  protected readonly diagnostics = signal<Record<string, DiagnosticResult>>({});

  protected readonly when = when;
  protected readonly label = label;
  protected readonly badgeClass = badgeClass;
  protected readonly errorText = errorText;

  constructor() {
    useAdminTitle('Integrations');
  }

  protected refreshAll(): void {
    this.integrations.reload();
    this.checklist.reload();
    this.deadJobs.reload();
    this.webhooks.reload();
    this.status.reload();
  }

  // ---- Fulfillment pause ----------------------------------------------------------

  protected async pause(): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Pause fulfillment?',
      message: 'New paid orders are held instead of being sent to the print provider. Orders already in production are not affected.',
      confirmLabel: 'Pause fulfillment',
    });
    if (!ok) return;
    const reason = this.pauseReason().trim() || null;
    if (await this.actions.run('pause', this.api.post('/fulfillment/pause', { paused: true, reason }), 'Fulfillment paused.')) {
      this.pauseReason.set('');
      this.refreshAll();
    }
  }

  protected async resume(): Promise<void> {
    const live = this.i()?.payments.stripeKeyMode === 'live' && this.i()?.fulfillment.mode !== 'mock';
    const ok = await this.confirm.ask({
      title: 'Resume fulfillment?',
      message: live
        ? 'Paid orders will be sent to Printify again. In automatic mode they go straight into production and Printify charges you for them.'
        : 'Paid orders will be sent to the fulfillment provider again.',
      details: ['Orders held while paused are not released automatically. Use "Release held orders" afterwards.'],
      confirmLabel: 'Resume fulfillment',
      danger: live,
      requireText: live ? 'RESUME' : null,
    });
    if (!ok) return;
    if (await this.actions.run('pause', this.api.post('/fulfillment/pause', { paused: false, confirm: true }), 'Fulfillment resumed.')) {
      this.refreshAll();
    }
  }

  protected async releaseHeld(): Promise<void> {
    const mode = this.i()?.fulfillment.mode;
    const ok = await this.confirm.ask({
      title: 'Release held orders?',
      message:
        mode === 'automatic'
          ? 'Every held order is sent to the provider and goes into production. The provider charges you for each one.'
          : mode === 'manual'
            ? 'Every held order is sent to the provider on hold. Each one still needs your approval before production.'
            : 'Every held order is submitted to the mock provider.',
      confirmLabel: 'Release held orders',
      danger: mode === 'automatic',
    });
    if (!ok) return;
    await this.actions.run<{ released: number }>('release', this.api.post('/fulfillment/release-held', { confirm: true }), (r) => `${r.released} order(s) released.`);
    this.refreshAll();
  }

  // ---- Diagnostics and setup ------------------------------------------------------

  protected async diagnose(name: 'stripe' | 'printify' | 'email'): Promise<void> {
    const result = await this.actions.run<DiagnosticResult>(`diag-${name}`, this.api.post(`/integrations/diagnostics/${name}`, {}));
    if (result) this.diagnostics.update((all) => ({ ...all, [name]: result }));
  }

  protected async registerPrintifyWebhooks(): Promise<void> {
    const url = this.i()?.printify.webhookUrl ?? '';
    const ok = await this.confirm.ask({
      title: 'Register Printify webhooks?',
      message: `Printify will send order updates (production, shipping, delivery) to:\n${url}`,
      details: ['Existing registrations for this address are kept; only missing ones are added.'],
      confirmLabel: 'Register webhooks',
    });
    if (!ok) return;
    await this.actions.run<{ created: string[]; existing: string[] }>(
      'webhooks',
      this.api.post('/integrations/printify/webhooks', { confirm: true }),
      (r) => `Registered ${r.created.length} new webhook(s); ${r.existing.length} were already in place.`,
    );
    this.refreshAll();
  }

  protected async syncCatalog(): Promise<void> {
    if (await this.actions.run('sync-all', this.api.post('/printify/sync-all', {}), 'Catalog refresh queued.')) {
      setTimeout(() => this.integrations.reload(), 5000);
    }
  }

  protected async retryJob(job: JobRecord): Promise<void> {
    const ok = await this.confirm.ask({
      title: `Retry "${job.type}"?`,
      message:
        job.type === 'fulfillment.submit'
          ? 'Fulfillment submissions check the provider for an existing order first, so retrying does not create a duplicate.'
          : 'The job runs again from the start.',
      confirmLabel: 'Retry job',
    });
    if (!ok) return;
    if (await this.actions.run('job', this.api.post(`/jobs/${job.id}/retry`, {}), 'Job queued again.')) {
      this.refreshAll();
    }
  }

  protected async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.notices.success('Copied.');
    } catch {
      this.notices.warning('Could not copy automatically. Select the text and copy it by hand.');
    }
  }
}
