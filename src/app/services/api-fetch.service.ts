import {Injectable} from '@angular/core';
import {HttpClient} from "@angular/common/http";
import {environment} from "../../environments/environment";
import {finalize, Observable, timeout} from "rxjs";
import {ServerStatusInterface} from "../interfaces/serverStatus.interface";
import {GamesBriefInterface} from "../interfaces/gamesBrief.interface";
import {GamesInfoInterface} from "../interfaces/gamesInfo.interface";
import {RawGamesInfoInterface} from "../interfaces/rawGamesInfo.interface";

@Injectable({
  providedIn: 'root'
})
export class ApiFetchService {
  public serverStatus: ServerStatusInterface[] = [];
  public isStatusLoading = false;
  public gamesStatus: GamesInfoInterface[] = [];
  public gamesBrief!: GamesBriefInterface
  public isGamesLoading = false
  public gamesError = false;
  public gamesSource: 'direct' | 's4' | 's3' = 'direct';
  private url: string = environment.API_URL
  private gameUrl: string = environment.GAME_URL

  constructor(
    private http: HttpClient
  ) {
  }

  public loadStatus(): Observable<ServerStatusInterface[]> {
    return this.http.get<ServerStatusInterface[]>(this.url)
  }

  public loadGames(): Observable<any> {
    return this.http.get<any>(`${this.gameUrl}${Date.now()}`)
  }

  loadStatusData(): void {
    this.serverStatus = [];
    this.isStatusLoading = true;
    const subscription = this.loadStatus().subscribe({
      next: (res) => {
        this.isStatusLoading = false
        if (res) {
          this.serverStatus = res
        } else {
          this.serverStatus = [{
            available: 'Offline',
            icon: 'fa-solid fa-bug',
            name: 'Empty API response'
          }]
          throw 'Empty API response'
        }
        subscription.unsubscribe()
      },
      error: err => {
        console.error(err)
        this.isStatusLoading = false
        this.serverStatus = [{
          available: 'Offline',
          icon: 'fa-solid fa-bug',
          name: err.name
        }]
        subscription.unsubscribe()
      }
    })

  }

  loadGameServers(): void {
    if (this.isGamesLoading) return;
    this.isGamesLoading = true;
    this.loadGames().pipe(
      timeout(35000),
      finalize(() => this.isGamesLoading = false)
    ).subscribe({
      next: res => {

        if (res?.servers && typeof res.servers === 'object') {
          this.gamesError = false;
          this.gamesSource = res._monitoring?.source || 'direct';
          this.gamesBrief = {
            status: "Online",
            record: res['record'],
            online: res['online'],
            slots: res['slots'],
            percent: res.slots ? 100 - res.online / res.slots * 100 : 100,
            recordday: res['recordday']
          }

          this.gamesStatus = Object.keys(res['servers']).map((key): GamesInfoInterface => {
            const value: RawGamesInfoInterface = res.servers[key];
            const online = value.status === 'online' ? value.online : 0;
            const slots = value.status === 'online' ? value.slots : 0;
            return {
              name: key,
              get status() {
                switch (value.status) {
                  case 'online':
                    return 'Online'
                  case 'Неизвестное ядро':
                    return 'Warning'
                  default:
                    return 'Offline'
                }

              },
              online, slots,
              percent: slots ? 100 - online / slots * 100 : 100
            };
          });
        } else {
          this.gamesError = true;
        }
      },
      error: () => {
        this.gamesError = true;
      }
    })
  }

}
