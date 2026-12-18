import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API_BASE_URL } from '../core/api';
import { AdminApi, AdminSession } from './admin-api';
import { FormBuilder } from '@angular/forms';
import {
  badgeClass,
  day,
  dollarsToCents,
  errorText,
  keepUnsaved,
  keepUnsavedEach,
  lastDayOf,
  linesToList,
  nullable,
  refillForm,
  sameAmount,
  sameValue,
} from './admin-format';
import { Confirm } from './admin-ui';
import { reportQuery } from './pages/range-filter';

@Component({ template: '' })
class Blank {}

describe('admin formatting helpers', () => {
  it('parses dollar amounts into cents and rejects anything ambiguous', () => {
    expect(dollarsToCents('25.99')).toBe(2599);
    expect(dollarsToCents('$4.95')).toBe(495);
    expect(dollarsToCents('1,200')).toBe(120000);
    expect(dollarsToCents('3')).toBe(300);
    expect(dollarsToCents('')).toBeNull();
    expect(dollarsToCents('2.999')).toBeNull();
    expect(dollarsToCents('-5')).toBeNull();
    expect(dollarsToCents('abc')).toBeNull();
  });

  it('turns blank text into null and splits lines', () => {
    expect(nullable('  ')).toBeNull();
    expect(nullable(' x ')).toBe('x');
    expect(linesToList('a\r\n\n b \n')).toEqual(['a', 'b']);
  });

  it('shows the API message with field details', () => {
    const err = new HttpErrorResponse({
      status: 400,
      error: { error: { code: 'validation_error', message: 'Please check the highlighted fields.', details: [{ path: 'slug', message: 'Invalid' }] } },
    });
    expect(errorText(err)).toBe('Please check the highlighted fields. (slug: Invalid)');
    expect(errorText(new HttpErrorResponse({ status: 0 }))).toContain('Could not reach the API');
  });

  it('colours statuses by meaning', () => {
    expect(badgeClass('paid')).toContain('badge--ok');
    expect(badgeClass('awaiting_approval')).toContain('badge--warn');
    expect(badgeClass('failed')).toContain('badge--error');
    expect(badgeClass('live')).toContain('badge--dark');
  });
});

describe('report date ranges', () => {
  it('sends an inclusive custom range as local midnights [from, day after to)', () => {
    expect(reportQuery({ preset: 'custom', from: '2026-12-01', to: '2026-12-31', mode: 'live' }, 'America/New_York')).toEqual({
      mode: 'live',
      tz: 'America/New_York',
      from: new Date(2026, 11, 1).toISOString(),
      to: new Date(2027, 0, 1).toISOString(),
    });
  });

  it('covers today in full for a preset, and leaves the mode to the API when not chosen', () => {
    const now = new Date(2026, 11, 17, 23, 30); // late evening, when UTC is already the next day in the Americas
    const q = reportQuery({ preset: '7', from: '', to: '', mode: '' }, '', now);
    expect(q['mode']).toBeUndefined();
    expect(q['tz']).toBeUndefined();
    expect(q['from']).toBe(new Date(2026, 11, 11).toISOString());
    expect(q['to']).toBe(new Date(2026, 11, 18).toISOString());
    expect(new Date(q['to']!).getTime()).toBeGreaterThan(now.getTime());
  });

  it('skips a malformed custom date instead of throwing', () => {
    expect(reportQuery({ preset: 'custom', from: '2026-12', to: '', mode: '' }, '')).toEqual({});
  });

  it('shows the last covered day, not the exclusive end', () => {
    expect(lastDayOf(new Date(2026, 11, 18).toISOString())).toBe(day(new Date(2026, 11, 17)));
  });
});

describe('refilling edit fields after a reload', () => {
  it('takes fresh data unless the field holds an unsaved change', () => {
    expect(keepUnsaved('old', 'old', 'new')).toBe('new'); // untouched
    expect(keepUnsaved('typed', 'old', 'new')).toBe('typed'); // unsaved edit survives
    expect(keepUnsaved('new', 'old', 'new')).toBe('new'); // just saved
    expect(keepUnsaved('typed', undefined, 'new')).toBe('new'); // first load
    expect(keepUnsaved('27.5', '25.99', '27.50', sameAmount)).toBe('27.50');
  });

  it('works per id and drops ids that no longer exist', () => {
    const current = { a: '1', b: 'typed', gone: 'x' };
    const loaded = { a: '1', b: '2', gone: 'x' };
    expect(keepUnsavedEach(current, loaded, { a: '10', b: '20' })).toEqual({ a: '10', b: 'typed' });
  });

  it('compares form values as text, field by field', () => {
    expect(sameValue({ n: 60, s: '', x: null }, { n: '60', s: null, x: '' })).toBe(true);
    expect(sameValue({ rows: [{ w: 20 }] }, { rows: [{ w: '20' }, { w: null }] })).toBe(false);
  });

  it('refills a form only while it has no unsaved changes', () => {
    const form = new FormBuilder().nonNullable.group({ email: [''], phone: [''] });
    refillForm(form, { email: 'a@example.com', phone: '' });
    form.controls.phone.setValue('555'); // edited, not saved
    refillForm(form, { email: 'b@example.com', phone: '' }); // another section saved
    expect(form.getRawValue()).toEqual({ email: 'a@example.com', phone: '555' });
    refillForm(form, { email: 'a@example.com', phone: '555' }); // this form saved
    expect(form.getRawValue()).toEqual({ email: 'a@example.com', phone: '555' });
    refillForm(form, { email: 'c@example.com', phone: '1' }, true); // another record
    expect(form.getRawValue()).toEqual({ email: 'c@example.com', phone: '1' });
  });
});

describe('AdminApi', () => {
  let http: HttpTestingController;
  let api: AdminApi;
  let session: AdminSession;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'admin/login', component: Blank },
          { path: 'admin/orders', component: Blank },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        // The static deployment points the browser at the API's own origin.
        { provide: API_BASE_URL, useValue: 'https://api.example.test' },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(AdminApi);
    session = TestBed.inject(AdminSession);
  });

  afterEach(() => http.verify());

  it('sends credentials and the CSRF token on writes', async () => {
    session.set({ user: { id: 'u1', email: 'o@example.test', name: 'Owner', role: 'owner' }, csrfToken: 'csrf-123' });
    const done = firstValueFrom(api.post('/orders/abc/approve-production', { confirm: true }));
    const req = http.expectOne('https://api.example.test/api/admin/orders/abc/approve-production');
    expect(req.request.method).toBe('POST');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.headers.get('X-CSRF-Token')).toBe('csrf-123');
    expect(req.request.body).toEqual({ confirm: true });
    req.flush({ ok: true });
    await done;
  });

  it('sends credentials on reads and drops empty query values', async () => {
    const done = firstValueFrom(api.get('/orders', { q: '', page: 2, mode: undefined }));
    const req = http.expectOne((r) => r.url === 'https://api.example.test/api/admin/orders');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.params.keys()).toEqual(['page']);
    expect(req.request.headers.has('X-CSRF-Token')).toBe(false);
    req.flush({ orders: [] });
    await done;
  });

  it('returns to the login page when the session has ended', async () => {
    session.set({ user: { id: 'u1', email: 'o@example.test', name: 'Owner', role: 'owner' }, csrfToken: 't' });
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/admin/orders');

    const done = firstValueFrom(api.get('/orders')).catch((e: unknown) => e);
    http.expectOne('https://api.example.test/api/admin/orders').flush(
      { error: { code: 'unauthorized', message: 'Your session has expired.' } },
      { status: 401, statusText: 'Unauthorized' },
    );
    const err = await done;
    expect(err).toBeInstanceOf(HttpErrorResponse);
    expect(session.user()).toBeNull();
    await new Promise((r) => setTimeout(r));
    expect(router.url).toBe('/admin/login?next=%2Fadmin%2Forders');
  });

  it('restore() reports no session on 401 instead of throwing', async () => {
    const done = api.restore();
    http.expectOne('https://api.example.test/api/admin/auth/me').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(await done).toBeNull();
  });

  it('restore() keeps the CSRF token from the session', async () => {
    const done = api.restore();
    http
      .expectOne('https://api.example.test/api/admin/auth/me')
      .flush({ user: { id: 'u1', email: 'o@example.test', name: 'Owner', role: 'owner' }, csrfToken: 'fresh' });
    expect((await done)?.name).toBe('Owner');
    expect(session.csrfToken()).toBe('fresh');
  });
});

describe('Confirm', () => {
  it('resolves with the answer and closes', async () => {
    const confirm = TestBed.inject(Confirm);
    const pending = confirm.ask({ title: 'Refund?', message: 'Sure?' });
    expect(confirm.request()?.title).toBe('Refund?');
    confirm.answer(true);
    expect(await pending).toBe(true);
    expect(confirm.request()).toBeNull();
  });

  it('a new question cancels the one still open', async () => {
    const confirm = TestBed.inject(Confirm);
    const first = confirm.ask({ title: 'One', message: '' });
    const second = confirm.ask({ title: 'Two', message: '' });
    expect(await first).toBe(false);
    confirm.answer(true);
    expect(await second).toBe(true);
  });
});
