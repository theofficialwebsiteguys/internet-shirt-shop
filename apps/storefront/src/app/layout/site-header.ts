import { Component, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { CartStore } from '../core/cart.store';
import { SettingsStore } from '../core/settings.store';

@Component({
  selector: 'app-site-header',
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './site-header.html',
  styleUrl: './site-header.scss',
})
export class SiteHeader {
  private readonly settingsStore = inject(SettingsStore);
  private readonly router = inject(Router);

  protected readonly cart = inject(CartStore);
  protected readonly settings = this.settingsStore.settings;
  protected readonly storeName = this.settingsStore.storeName;

  protected readonly menuOpen = signal(false);

  protected readonly utilityItems = computed(() => this.settings()?.utilityBarItems ?? []);

  /** Shown while the API is running on mock payments or mock fulfillment. */
  protected readonly demoNotice = computed(() =>
    this.settingsStore.isDemoMode() ? 'Demo mode: orders placed here are simulated and nothing ships.' : null,
  );

  protected readonly cartLabel = computed(() => {
    const count = this.cart.count();
    return count === 1 ? 'Cart, 1 item' : `Cart, ${count} items`;
  });

  constructor() {
    // Close the mobile menu whenever navigation finishes.
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.menuOpen.set(false));
  }

  protected toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }
}
