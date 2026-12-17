import { Component, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, of } from 'rxjs';
import { ApiClient } from '../../core/api';
import { Seo } from '../../core/seo';

@Component({
  selector: 'app-size-guide',
  imports: [RouterLink],
  templateUrl: './size-guide.html',
  styleUrl: './size-guide.scss',
})
export class SizeGuide {
  private readonly api = inject(ApiClient);
  private readonly seo = inject(Seo);

  protected readonly guides = rxResource({
    stream: () => this.api.sizeGuide(),
    id: 'size-guide',
  });

  /** Optional owner-written intro. A missing page must not break the charts. */
  protected readonly intro = rxResource({
    stream: () => this.api.page('sizeGuide').pipe(catchError(() => of(null))),
    id: 'size-guide-intro',
  });

  constructor() {
    this.seo.apply({
      title: 'Size guide',
      description: 'Measurements for every shirt we print, so you can pick the right size first time.',
      path: '/size-guide',
    });
  }
}
