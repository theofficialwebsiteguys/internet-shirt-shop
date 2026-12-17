import { Component, effect, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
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

  constructor() {
    // Page titles read "<page> | <store>", so they need the configured store name.
    effect(() => {
      const name = this.settings.settings()?.storeName;
      if (name) this.seo.setSiteName(name);
    });
  }
}
