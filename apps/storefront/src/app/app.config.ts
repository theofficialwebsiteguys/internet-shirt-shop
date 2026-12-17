import { provideHttpClient, withFetch } from '@angular/common/http';
import { ApplicationConfig, provideAppInitializer, provideBrowserGlobalErrorListeners, inject } from '@angular/core';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { Attribution } from './core/attribution';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      // Catalog pages are long: land at the top unless the browser is restoring a position.
      withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' }),
    ),
    // `withFetch` is required for HttpClient to work during server rendering.
    provideHttpClient(withFetch()),
    provideClientHydration(withEventReplay()),
    // Record any campaign parameters before the first navigation rewrites the URL.
    provideAppInitializer(() => inject(Attribution).capture()),
  ],
};
