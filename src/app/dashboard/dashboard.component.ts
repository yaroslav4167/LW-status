import {Component, OnDestroy, OnInit} from '@angular/core';
import {EMPTY, fromEvent, startWith, Subscription, switchMap, timer} from 'rxjs';
import {ApiFetchService} from "../services/api-fetch.service";
import {InfrastructureStatusService} from '../services/infrastructure-status.service';

@Component({
  selector: 'app-dashboard',
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss']
})
export class DashboardComponent implements OnInit, OnDestroy {
  private polling?: Subscription;

  constructor(public apiFetch: ApiFetchService, public infrastructure: InfrastructureStatusService) {
  }

  ngOnInit(): void {
    this.polling = fromEvent(document, 'visibilitychange').pipe(
      startWith(null),
      switchMap(() => document.hidden ? EMPTY : timer(0, 30000))
    ).subscribe(() => this.apiFetch.loadGameServers());
  }

  ngOnDestroy(): void {
    this.polling?.unsubscribe();
  }
}
