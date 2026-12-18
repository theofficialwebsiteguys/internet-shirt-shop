import { HttpClient, HttpErrorResponse, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, catchError, firstValueFrom, tap, throwError } from 'rxjs';
import { API_BASE_URL } from '../core/api';
import type { AdminSessionResponse, AdminUser } from './admin-types';

type QueryValue = string | number | boolean | null | undefined;

/**
 * Holds the signed-in admin and the CSRF token the API issued with the session.
 * The session itself lives in an HttpOnly cookie the browser manages; this only
 * remembers what the page needs to make write requests.
 */
@Injectable({ providedIn: 'root' })
export class AdminSession {
  readonly user = signal<AdminUser | null>(null);
  readonly csrfToken = signal<string | null>(null);

  set(session: AdminSessionResponse): void {
    this.user.set(session.user);
    this.csrfToken.set(session.csrfToken);
  }

  clear(): void {
    this.user.set(null);
    this.csrfToken.set(null);
  }
}

/**
 * HTTP access to `/api/admin/*` (and the development simulation routes).
 *
 * - Requests carry credentials so the session cookie is sent even when the API
 *   is on another origin (the static deployment talks to `api.<domain>`).
 * - Write requests carry the CSRF token in `X-CSRF-Token`, which the API checks.
 * - A 401 anywhere means the session ended: the page returns to the login screen.
 */
@Injectable({ providedIn: 'root' })
export class AdminApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);
  private readonly session = inject(AdminSession);
  private readonly router = inject(Router);

  // ---- Session -------------------------------------------------------------------

  /** Resolves the current session, or null when nobody is signed in. */
  async restore(): Promise<AdminUser | null> {
    if (this.session.user()) return this.session.user();
    try {
      const me = await firstValueFrom(
        this.http.get<AdminSessionResponse>(this.url('/api/admin/auth/me'), { withCredentials: true }),
      );
      this.session.set(me);
      return me.user;
    } catch (err) {
      if (err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403)) {
        this.session.clear();
        return null;
      }
      throw err;
    }
  }

  login(email: string, password: string): Observable<AdminSessionResponse> {
    return this.http
      .post<AdminSessionResponse>(this.url('/api/admin/auth/login'), { email, password }, { withCredentials: true })
      .pipe(tap((s) => this.session.set(s)));
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.post('/auth/logout', {}));
    } catch {
      // Signing out locally is still correct if the request failed.
    }
    this.session.clear();
    await this.router.navigateByUrl('/admin/login');
  }

  // ---- Generic helpers (paths are relative to /api/admin) ------------------------

  get<T>(path: string, query?: Record<string, QueryValue>): Observable<T> {
    return this.guard(
      this.http.get<T>(this.url(`/api/admin${path}`), { withCredentials: true, params: toParams(query) }),
    );
  }

  post<T>(path: string, body: unknown = {}): Observable<T> {
    return this.guard(this.http.post<T>(this.url(`/api/admin${path}`), body, this.writeOptions()));
  }

  patch<T>(path: string, body: unknown): Observable<T> {
    return this.guard(this.http.patch<T>(this.url(`/api/admin${path}`), body, this.writeOptions()));
  }

  put<T>(path: string, body: unknown): Observable<T> {
    return this.guard(this.http.put<T>(this.url(`/api/admin${path}`), body, this.writeOptions()));
  }

  delete<T>(path: string, body: unknown = {}): Observable<T> {
    return this.guard(this.http.delete<T>(this.url(`/api/admin${path}`), { ...this.writeOptions(), body }));
  }

  /** Development-only simulation routes (`/api/dev/*`). They do not exist in production. */
  devPost<T>(path: string, body: unknown = {}): Observable<T> {
    return this.guard(this.http.post<T>(this.url(`/api/dev${path}`), body, this.writeOptions()));
  }

  // ---- Internals -----------------------------------------------------------------

  private writeOptions(): { withCredentials: true; headers: HttpHeaders } {
    let headers = new HttpHeaders();
    const token = this.session.csrfToken();
    if (token) headers = headers.set('X-CSRF-Token', token);
    return { withCredentials: true, headers };
  }

  private guard<T>(request: Observable<T>): Observable<T> {
    return request.pipe(
      catchError((err: unknown) => {
        if (err instanceof HttpErrorResponse && err.status === 401) {
          this.session.clear();
          const next = this.router.url.startsWith('/admin') ? this.router.url : '/admin';
          void this.router.navigate(['/admin/login'], { queryParams: { next } });
        }
        return throwError(() => err);
      }),
    );
  }

  private url(path: string): string {
    return `${this.base}${path}`;
  }
}

function toParams(query?: Record<string, QueryValue>): HttpParams | undefined {
  if (!query) return undefined;
  let params = new HttpParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') continue;
    params = params.set(key, String(value));
  }
  return params;
}
