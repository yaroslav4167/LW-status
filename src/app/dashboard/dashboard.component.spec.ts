import {CommonModule} from '@angular/common';
import {ComponentFixture, fakeAsync, TestBed, tick} from '@angular/core/testing';
import {HttpClientTestingModule, HttpTestingController} from '@angular/common/http/testing';
import {of} from 'rxjs';
import {environment} from '../../environments/environment';
import {DashboardComponent} from './dashboard.component';
import {InfrastructureAlertComponent} from '../infrastructure-alert/infrastructure-alert.component';
import {LocalizationModule} from '../i18n/localization.module';
import {ApiFetchService} from '../services/api-fetch.service';
import {InfrastructureStatusService} from '../services/infrastructure-status.service';

describe('Dashboard game updates', () => {
  it('uses the public snapshot and falls back on timeouts or invalid data', fakeAsync(() => {
    TestBed.configureTestingModule({imports: [HttpClientTestingModule]});
    const http = TestBed.inject(HttpTestingController);
    const api = TestBed.inject(ApiFetchService);
    const previousUrl = environment.GAME_CACHE_URL;
    environment.GAME_CACHE_URL = '/snapshot';
    const snapshot = {online: 3, slots: 10, servers: {}, record: 5, recordday: 4};
    const modified = 'Thu, 31 Dec 2026 15:54:01 GMT';
    try {
      api.loadGameServers();
      http.expectOne(r => r.url === '/snapshot').flush(snapshot, {headers: {'Last-Modified': modified}});
      expect(api.gamesUpdatedAt).toBe(Date.parse(modified));
      expect(api.gamesBrief.online).toBe(3);
      http.verify();
      api.loadGameServers();
      const slow = http.expectOne(r => r.url === '/snapshot');
      tick(2000);
      expect(slow.cancelled).toBeTrue();
      http.expectOne(r => r.url.startsWith(environment.GAME_URL)).flush({...snapshot, _monitoring: {source: 's3'}});
      expect(api.gamesSource).toBe('s3');
      expect(api.gamesUpdatedAt).toBeNull();
      api.loadGameServers();
      http.expectOne(r => r.url === '/snapshot').flush({...snapshot, servers: {broken: null}});
      http.expectOne(r => r.url.startsWith(environment.GAME_URL)).flush(snapshot);
      expect(api.gamesError).toBeFalse();
      http.verify();
    } finally {
      environment.GAME_CACHE_URL = previousUrl;
    }
  }));

  it('avoids overlapping checks, pauses while hidden and refreshes on return', fakeAsync(() => {
    TestBed.configureTestingModule({imports: [HttpClientTestingModule]});
    const http = TestBed.inject(HttpTestingController);
    const api = TestBed.inject(ApiFetchService);
    const dashboard = new DashboardComponent(api, TestBed.inject(InfrastructureStatusService));
    const hidden = spyOnProperty(document, 'hidden').and.returnValue(false);
    dashboard.ngOnInit();
    tick(0);
    api.loadGameServers();
    http.expectOne(() => true).flush({online: 2, slots: 10, servers: {}});
    tick(30000);
    expect(api.gamesBrief.online).toBe(2);
    http.expectOne(() => true).flush({online: 3, slots: 10, servers: {}});
    expect(api.gamesBrief.online).toBe(3);
    hidden.and.returnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    tick(60000);
    http.verify();
    hidden.and.returnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    tick(0);
    http.expectOne(() => true).flush({online: 4, slots: 10, servers: {}});
    dashboard.ngOnDestroy();
    tick(30000);
    http.verify();
  }));
});

describe('Dashboard card layout', () => {
  let fixture: ComponentFixture<DashboardComponent>;
  const longName = 'ATM 10 (play.logixy.net:3637)';
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CommonModule, LocalizationModule],
      declarations: [DashboardComponent, InfrastructureAlertComponent],
      providers: [
        {provide: ApiFetchService, useValue: {
          loadGameServers: () => {}, isGamesLoading: false,
          gamesStatus: [longName, 'SkyTech', 'server-with-an-extremely-long-unbroken-hostname.example.net:3637'].map(name =>
            ({name, status: 'Online', online: 0, slots: 20, percent: 100}))
        }},
        {provide: InfrastructureStatusService, useValue: {
          refresh: () => {}, state$: of({devices: [{name: longName, icon: 'fa-solid fa-server', available: 'Online'}],
            loading: false, error: false, checkedAt: null})
        }}
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(DashboardComponent);
    fixture.nativeElement.style.display = 'block';
    fixture.detectChanges();
  });
  afterEach(() => fixture.destroy());

  it('keeps long names, status and player counts inside equally sized cards', () => {
    const host: HTMLElement = fixture.nativeElement;
    for (const width of [280, 320, 480, 900]) {
      host.style.width = `${width}px`;
      const cards = Array.from(host.querySelectorAll<HTMLElement>('.game'));
      const first = cards[0].getBoundingClientRect();
      expect(first.width).toBeGreaterThan(0);
      cards.forEach(card => {
        const bounds = card.getBoundingClientRect();
        expect(Math.abs(bounds.width - first.width)).toBeLessThan(1);
        expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
        card.querySelectorAll<HTMLElement>('.game__wrapper, .game__info__name, .game__info__state, .game-slots').forEach(element => {
          const rect = element.getBoundingClientRect();
          expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
          expect(rect.right).toBeLessThanOrEqual(bounds.right + 1);
        });
      });
      const infra: HTMLElement = host.querySelector('.status')!;
      expect(infra.scrollWidth).toBeLessThanOrEqual(infra.clientWidth + 1);
    }
    expect(host.querySelector('.game__info__name')?.textContent).toBe(longName);
    expect(host.querySelector('.game__info__name')?.getAttribute('title')).toBe(longName);
  });
});
