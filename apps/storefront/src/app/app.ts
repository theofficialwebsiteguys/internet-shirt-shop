import { Location } from '@angular/common';
import { Component, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Seo } from './core/seo';
import { SettingsStore } from './core/settings.store';
import { SiteFooter } from './layout/site-footer';
import { SiteHeader } from './layout/site-header';

@Component({
  imports: [RouterOutlet, SiteHeader, SiteFooter],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  private readonly settings = inject(SettingsStore);
  private readonly seo = inject(Seo);

  /** The admin area has its own layout, so the store header and footer step aside there. */
  protected readonly isAdmin = toSignal(
    inject(Router).events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => isAdminPath(e.urlAfterRedirects)),
    ),
    { initialValue: isAdminPath(inject(Location).path()) },
  );

  constructor() {
    // Page titles read "<page> | <store>", so they need the configured store name.
    effect(() => {
      const name = this.settings.settings()?.storeName;
      if (name) this.seo.setSiteName(name);
    });
  }
}

function isAdminPath(url: string): boolean {
  return url === '/admin' || url.startsWith('/admin/') || url.startsWith('/admin?');
}
