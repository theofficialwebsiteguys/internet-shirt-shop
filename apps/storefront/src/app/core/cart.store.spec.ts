import { TestBed } from '@angular/core/testing';
import { CartStore, MAX_QUANTITY_PER_LINE, MAX_TOTAL_UNITS } from './cart.store';

describe('CartStore', () => {
  let cart: CartStore;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    cart = TestBed.inject(CartStore);
  });

  it('starts empty', () => {
    expect(cart.isEmpty()).toBe(true);
    expect(cart.count()).toBe(0);
  });

  it('merges repeat additions of the same variant into one line', () => {
    cart.add('variant-a', 2);
    cart.add('variant-a', 3);

    expect(cart.items()).toEqual([{ variantId: 'variant-a', quantity: 5 }]);
    expect(cart.count()).toBe(5);
  });

  it('refuses to exceed the per-line limit the API enforces', () => {
    expect(cart.add('variant-a', MAX_QUANTITY_PER_LINE)).toBeNull();

    const problem = cart.add('variant-a', 1);

    expect(problem).toContain(String(MAX_QUANTITY_PER_LINE));
    expect(cart.count()).toBe(MAX_QUANTITY_PER_LINE);
  });

  it('refuses to exceed the whole-order unit limit', () => {
    for (let i = 0; i < MAX_TOTAL_UNITS / MAX_QUANTITY_PER_LINE; i++) {
      expect(cart.add(`variant-${i}`, MAX_QUANTITY_PER_LINE)).toBeNull();
    }

    expect(cart.count()).toBe(MAX_TOTAL_UNITS);
    expect(cart.add('one-too-many', 1)).toContain(String(MAX_TOTAL_UNITS));
  });

  it('removes a line when its quantity drops to zero', () => {
    cart.add('variant-a', 2);
    cart.setQuantity('variant-a', 0);

    expect(cart.isEmpty()).toBe(true);
  });

  it('persists across instances and discards malformed stored lines', () => {
    cart.add('variant-a', 2);

    localStorage.setItem(
      'iss.cart.v1',
      JSON.stringify([{ variantId: 'variant-a', quantity: 2 }, { variantId: 7 }, null, { quantity: 1 }]),
    );
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});

    expect(TestBed.inject(CartStore).items()).toEqual([{ variantId: 'variant-a', quantity: 2 }]);
  });

  it('clamps a stored quantity that exceeds the per-line limit', () => {
    localStorage.setItem('iss.cart.v1', JSON.stringify([{ variantId: 'variant-a', quantity: 9999 }]));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});

    expect(TestBed.inject(CartStore).items()).toEqual([
      { variantId: 'variant-a', quantity: MAX_QUANTITY_PER_LINE },
    ]);
  });
});
