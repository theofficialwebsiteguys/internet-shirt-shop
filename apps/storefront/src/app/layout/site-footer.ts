import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SettingsStore } from '../core/settings.store';

@Component({
  selector: 'app-site-footer',
  imports: [RouterLink],
  templateUrl: './site-footer.html',
  styleUrl: './site-footer.scss',
})
export class SiteFooter {
  private readonly store = inject(SettingsStore);

  protected readonly settings = this.store.settings;
  protected readonly storeName = this.store.storeName;
  protected readonly year = new Date().getFullYear();

  protected readonly socialLinks = computed(() => this.settings()?.socialLinks ?? []);
  protected readonly paymentMethods = computed(() => this.settings()?.paymentMethods ?? []);
}
