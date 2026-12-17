import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { InjectionToken, Injectable, inject } from '@angular/core';
import type {
  ApiErrorBody,
  CartLineInput,
  CartValidationResponse,
  CheckoutRequest,
  CheckoutResponse,
  CheckoutStatusResponse,
  CollectionDetail,
  CollectionSummary,
  ColorOption,
  ContactRequest,
  GarmentGuide,
  PolicyPage,
  ProductDetail,
  ProductSummary,
  PublicSettings,
  TrackingResponse,
} from '@iss/shared-types';
import type { Observable } from 'rxjs';

/**
 * Origin the API lives on.
 *
 * Empty means same-origin: every call is relative, which is what the dev server
 * and the SSR server both arrange by proxying `/api`. That is the default and
 * needs no configuration.
 *
 * To point the storefront at an API on another origin (say the frontend on
 * `shop.example.com` and the API on `api.example.com`), set the meta tag in
 * `index.html`. Note that the API's `CORS_ALLOWED_ORIGINS` must then list this
 * frontend's origin, and that admin cookies only survive the hop when the two
 * are on the same site, so prefer subdomains of one domain over two unrelated
 * hosts such as `*.onrender.com`.
 *
 * During server rendering there is no origin to be relative to, so the server
 * config overrides this with the API's own address.
 */
export const API_BASE_URL = new InjectionToken<string>('API_BASE_URL', {
  providedIn: 'root',
  factory: () => {
    const configured = inject(DOCUMENT)
      .querySelector('meta[name="iss-api-origin"]')
      ?.getAttribute('content')
      ?.trim();
    return configured ? configured.replace(/\/+$/, '') : '';
  },
});

/**
 * Turns a failed request into something worth showing a customer. The API's own
 * message is preferred when it sent one; everything else gets a generic line so
 * internal detail never reaches the page.
 */
export function apiErrorMessage(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) {
      return 'We could not reach the store. Check your connection and try again.';
    }
    if (error.status === 429) {
      return 'Too many attempts. Please wait a minute and try again.';
    }
    const body = error.error as ApiErrorBody | string | null;
    if (body && typeof body === 'object' && body.error?.message) {
      return body.error.message;
    }
  }
  return fallback;
}

/** True when a lookup came back empty, so the page can render "not found" instead of an error. */
export function isNotFound(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.status === 404;
}

/** Shape of `GET /api/products/facets`, which has no entry in shared-types. */
export interface CatalogFacets {
  colors: ColorOption[];
  sizes: string[];
}

export interface ProductQuery {
  collection?: string;
  featured?: boolean;
  color?: string;
  size?: string;
}

/** Response of the development-only mock checkout session endpoint. */
export interface MockCheckoutSession {
  orderNumber: string;
  paymentStatus: string;
  expiresAt: string | null;
  currency: string;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  allowedCountries: string[];
  items: Array<{
    name: string;
    color: string;
    size: string;
    quantity: number;
    unitPriceCents: number;
    imageUrl: string | null;
  }>;
}

export interface MockCheckoutDetails {
  email: string;
  name: string;
  phone?: string | null;
  address: {
    line1: string;
    line2?: string | null;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
}

@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  // -- Store ----------------------------------------------------------------

  settings(): Observable<PublicSettings> {
    return this.get<PublicSettings>('/api/settings');
  }

  // -- Catalog --------------------------------------------------------------

  products(query: ProductQuery = {}): Observable<ProductSummary[]> {
    let params = new HttpParams();
    if (query.collection) params = params.set('collection', query.collection);
    if (query.featured) params = params.set('featured', 'true');
    if (query.color) params = params.set('color', query.color);
    if (query.size) params = params.set('size', query.size);
    return this.get<ProductSummary[]>('/api/products', params);
  }

  facets(): Observable<CatalogFacets> {
    return this.get<CatalogFacets>('/api/products/facets');
  }

  product(slug: string): Observable<ProductDetail> {
    return this.get<ProductDetail>(`/api/products/${encodeURIComponent(slug)}`);
  }

  collections(): Observable<CollectionSummary[]> {
    return this.get<CollectionSummary[]>('/api/collections');
  }

  collection(slug: string): Observable<CollectionDetail> {
    return this.get<CollectionDetail>(`/api/collections/${encodeURIComponent(slug)}`);
  }

  // -- Content --------------------------------------------------------------

  page(key: string): Observable<PolicyPage> {
    return this.get<PolicyPage>(`/api/pages/${encodeURIComponent(key)}`);
  }

  sizeGuide(): Observable<GarmentGuide[]> {
    return this.get<GarmentGuide[]>('/api/size-guide');
  }

  // -- Cart and checkout ----------------------------------------------------

  validateCart(items: CartLineInput[], country?: string): Observable<CartValidationResponse> {
    return this.http.post<CartValidationResponse>(this.url('/api/cart/validate'), { items, country });
  }

  checkout(body: CheckoutRequest): Observable<CheckoutResponse> {
    return this.http.post<CheckoutResponse>(this.url('/api/checkout'), body);
  }

  checkoutStatus(sessionId: string): Observable<CheckoutStatusResponse> {
    return this.get<CheckoutStatusResponse>('/api/checkout/status', new HttpParams().set('session_id', sessionId));
  }

  // -- Orders and support ---------------------------------------------------

  tracking(token: string): Observable<TrackingResponse> {
    return this.get<TrackingResponse>(`/api/tracking/${encodeURIComponent(token)}`);
  }

  requestTrackingLink(email: string, orderNumber: string): Observable<{ ok: boolean; message: string }> {
    return this.http.post<{ ok: boolean; message: string }>(this.url('/api/tracking/request-link'), { email, orderNumber });
  }

  contact(body: ContactRequest): Observable<{ ok: boolean }> {
    return this.http.post<{ ok: boolean }>(this.url('/api/support/contact'), body);
  }

  // -- Mock checkout (development only) -------------------------------------
  // Stands in for the hosted Stripe page while PAYMENTS_MODE=mock. These routes
  // exist only when the API runs with dev tools enabled, never in production.

  mockCheckout(sessionId: string): Observable<MockCheckoutSession> {
    return this.get<MockCheckoutSession>(`/api/dev/mock-checkout/${encodeURIComponent(sessionId)}`);
  }

  completeMockCheckout(sessionId: string, body: MockCheckoutDetails): Observable<{ redirectUrl: string }> {
    return this.http.post<{ redirectUrl: string }>(
      this.url(`/api/dev/mock-checkout/${encodeURIComponent(sessionId)}/complete`),
      body,
    );
  }

  abandonMockCheckout(sessionId: string, outcome: 'fail' | 'expire'): Observable<{ redirectUrl: string }> {
    return this.http.post<{ redirectUrl: string }>(
      this.url(`/api/dev/mock-checkout/${encodeURIComponent(sessionId)}/${outcome}`),
      {},
    );
  }

  // -- Internals ------------------------------------------------------------

  private get<T>(path: string, params?: HttpParams): Observable<T> {
    return this.http.get<T>(this.url(path), params ? { params } : {});
  }

  private url(path: string): string {
    return `${this.base}${path}`;
  }
}
