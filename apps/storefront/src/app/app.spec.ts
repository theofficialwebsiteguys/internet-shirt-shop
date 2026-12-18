import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { PublicSettings } from '@iss/shared-types';
import { App } from './app';

const SETTINGS: Partial<PublicSettings> = {
  storeName: 'Test Shirt Shop',
  tagline: 'Shirts for testing',
  utilityBarItems: ['Free shipping over $50'],
  socialLinks: [],
  paymentMethods: [],
  currency: 'USD',
  shipping: [],
  checkoutAvailable: true,
  isDemoMode: false,
  hasMockCatalog: false,
};

describe('App', () => {
  let fixture: ComponentFixture<App>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    // The header and footer share one settings request; nothing stabilises until it answers.
    for (const request of http.match('/api/settings')) {
      request.flush(SETTINGS);
    }
    await fixture.whenStable();
  });

  afterEach(() => {
    http.verify();
  });

  it('should create the app', () => {
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('renders the store chrome around the routed page', () => {
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelector('app-site-header')).toBeTruthy();
    expect(compiled.querySelector('app-site-footer')).toBeTruthy();
    expect(compiled.querySelector('main#main')).toBeTruthy();
  });

  it('offers a skip link as the first focusable element', () => {
    const skip = (fixture.nativeElement as HTMLElement).querySelector('a.skip-link');

    expect(skip?.getAttribute('href')).toBe('#main');
  });

  it('shows the configured store name', () => {
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.textContent).toContain('Test Shirt Shop');
  });
});

describe('App in the admin area', () => {
  it('drops the store header and footer on /admin pages', async () => {
    @Component({ template: '<p>admin page</p>' })
    class AdminStub {}

    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([{ path: 'admin', component: AdminStub }]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(App);
    await TestBed.inject(Router).navigateByUrl('/admin');
    fixture.detectChanges();
    for (const request of http.match('/api/settings')) request.flush(SETTINGS);
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-site-header')).toBeNull();
    expect(compiled.querySelector('app-site-footer')).toBeNull();
    expect(compiled.textContent).toContain('admin page');
  });
});
