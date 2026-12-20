import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Home } from './home';

const COLLECTION = {
  id: 'c1',
  slug: 'never-forget',
  name: 'Never Forget.',
  description: null,
  featuredImageUrl: null,
  artworkUrl: null,
  productCount: 2,
  marketingLinks: [],
  products: [],
  seoTitle: null,
  seoDescription: null,
};

describe('Home featured collection', () => {
  async function render(featuredCollectionSlug: string | null): Promise<{ page: HTMLElement; http: HttpTestingController }> {
    await TestBed.configureTestingModule({
      imports: [Home],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(Home);
    // Each answer can trigger the next request, so keep answering until the page goes quiet.
    for (let round = 0; round < 5; round++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      for (const r of http.match('/api/settings')) r.flush({ currency: 'USD', shipping: [], featuredCollectionSlug });
      for (const r of http.match((req) => req.url.startsWith('/api/products'))) r.flush([]);
      for (const r of http.match('/api/collections/never-forget')) r.flush(COLLECTION);
    }
    await fixture.whenStable();
    fixture.detectChanges();
    return { page: fixture.nativeElement as HTMLElement, http };
  }

  it('shows no collections when the owner chose None', async () => {
    const { page, http } = await render(null);

    expect(page.textContent).toContain('Shop all shirts');
    expect(page.querySelector('a[href*="/collections"]')).toBeNull();
    http.verify();
  });

  it('shows the chosen collection', async () => {
    const { page, http } = await render('never-forget');

    expect(page.querySelector('a[href="/collections/never-forget"]')?.textContent).toContain('Never Forget.');
    expect(page.textContent).toContain('Browse collections');
    http.verify();
  });
});
