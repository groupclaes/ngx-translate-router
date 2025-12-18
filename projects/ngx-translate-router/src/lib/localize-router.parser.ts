
import { firstValueFrom, map, Observer } from 'rxjs';
import { Location } from "@angular/common";
import { Inject, Injectable, PLATFORM_ID } from "@angular/core";
import { InterpolatableTranslationObject, Language, StrictTranslation, TranslateService, TranslateStore } from "@ngx-translate/core";
import { CacheMechanism, LocalizeRouterSettings } from "./localize-router.config";
import { NavigationExtras, Params, Route, Routes } from "@angular/router";
import { HttpParams } from "@angular/common/http";
import { Observable } from "rxjs";
import { deepCopy } from './util';
import { isPlatformServer } from '@angular/common';

const COOKIE_EXPIRY = 30; // 1 month
/**
 * Abstract class for parsing localization
 * @copyright Group Claes NV
 * @author OhSoooLucky
 * @author Gilsdav
 * @version 8.0.0
 */
@Injectable()
export abstract class LocalizeParser {
  private _activeTranslations: any;
  private _locales: Array<string>
  private _configuredCacheMechanism: (value?: string) => string
  /**
   * List of the initial base routes to use in manipulation
   */
  private _originalRoutes: Routes;
  /**
   * The base wildcard route extracted from the base routes
   */
  private _wildcardRoute: Route;
  /**
   * The currently selected language routes
   */
  private _languageRouteList: { [key: Language]: Route } = {};

  private _routes: Routes;

  /**
   * Prefix used to get route translations from ngx-translate
   */
  protected prefix: string;
  /**
   * Escape prefix to exclude routes from localization
   */
  protected escapePrefix: string;

  routes: Readonly<Routes>;
  defaultLang: string;

  /**
   * 
   * Get/Set'rs
   *
   */
  private get _cachedLang(): string {
    return this._configuredCacheMechanism()
  }
  private set _cachedLang(value: string) {
    this._configuredCacheMechanism(value)
  }

  /**
   * Retrieve all configured locales
   */
  get locales(): ReadonlyArray<string> {
    return this._locales
  }
  protected set locales(value: Array<string>) {
    this._locales = value
  }
 
  /**
   * Currently configured locale/language in ngx-translate
   */
  get currentLang(): string {
    return this.translate.getCurrentLang()
  }

  /**
   * Prefix for the configured locale in ngx-translate
   */
  get urlPrefix(): string {
    return this._getPrefixUrl()
  }

  get currentLangRoute(): Route {
    return this._languageRouteList[this.currentLang]
  }

  constructor(
    @Inject(TranslateService)
    private readonly translate: TranslateService,
    @Inject(Location)
    private readonly location: Location,
    @Inject(LocalizeRouterSettings)
    private readonly settings: LocalizeRouterSettings,
    @Inject(PLATFORM_ID)
    private readonly platformId: any) {
    
    this._configuredCacheMechanism = this._getCacheMechanismHandler()
  }

  
  /**
   * Load routes and fetch necessary data
   */
  abstract load(routes: Routes): Promise<void>;

  /**
   * Initialize language and routes, register all routes for SSR/SSG (Angular Universal SSR)
   * @param routes base routes used to create locale routes from
   */
  protected init(routes: Routes): Promise<void> {
    let selectedLanguage: string;

    this._wildcardRoute = undefined
  
    if (!this.locales || !this.locales.length || this.locales.length === 0) {
      return Promise.resolve()
    }

    // Reinitialize the routes
    this._routes = []

    const localizableRoutes = deepCopy(routes)

    /** detect current language */
    const locationLang = this.getLocationLang();
    const browserLang = this._getBrowserLang();

    if (this.settings.defaultLangFunction) {
      this.defaultLang = this.settings.defaultLangFunction(this._locales,this._cachedLang, browserLang);
    } else {
      this.defaultLang = this._cachedLang || browserLang || this.locales[0];
    }
    selectedLanguage = locationLang || this.defaultLang;
    this.translate.setFallbackLang(this.defaultLang);

    if (this.settings.alwaysSetPrefix) {
      // Redirect the root page to the default prefix when `alwaysSetPrefix` is set
      this._routes.push( { path: '', redirectTo: this.defaultLang, pathMatch: 'full' } );
    }


    // Extract the wildcard to put last
    this._wildcardRoute = localizableRoutes.find((route: Route) => route.path === '**');

    // Filter out skipRouteLocalization routes that can be skipped from localization
    for (let i = localizableRoutes.length - 1; i >= 0; i--) {
      if (localizableRoutes[i].data
        && localizableRoutes[i].data['skipRouteLocalization']) {
        if (this.settings.alwaysSetPrefix) {
          // Remove the route from the localizable routes and add to the root routes
          this._routes.push(localizableRoutes[i]);
        } else  if (localizableRoutes[i].redirectTo === undefined
          || !(localizableRoutes[i].data['skipRouteLocalization']['localizeRedirectTo'])
          || typeof localizableRoutes[i].redirectTo === 'function') {
          // Remove from routes to translate only if doesn't have a
          // `redirectTo` or if `redirectTo` is a function
          // or `skipRouteLocalization.localizeRedirectTo` property
          // or if redirectTo is a function
          // and add it to the base routes
          this._routes.push(localizableRoutes.splice(i, 1)[0]);
        }
      }
    }

    // Add wildcard route to the localizableRoutes for child redirections?
    if (this._wildcardRoute) {
      localizableRoutes.push(this._wildcardRoute)
    }


    // Load the initial route
    if (localizableRoutes && localizableRoutes.length) {
      this._originalRoutes = localizableRoutes

      if (isPlatformServer(this.platformId)) {
        // SSR -> Load all languages and routes for SSG
        for (const language of this.locales) {
          this.translateRoutes(language, false)
        }
      } else if (this.settings.alwaysSetPrefix) {
        // Always setup translations for the default locale
        this.translateRoutes(this.defaultLang, true)
      }
    }

    /**
     *  Add the wildcard to the root
     * If `redirectTo` or `skipRouteLocalization.localizeRedirectTo` is set,
     * add it to the root to redirect to the default route
     */
    if (this._wildcardRoute) {
      this._routes.push(this._wildcardRoute)
    }

    /** translate routes */
    return firstValueFrom(
      this.translateRoutes(selectedLanguage)
    );
  }

  /**
   * Add current lang as prefix to given url
   */
  addPrefixToUrl(url: string, language?: Language): string {
    const splitUrl = url.split('?');
    const isRootPath = splitUrl[0].length === 1 && splitUrl[0][0] === '/';
    // Remove trailing slash
    splitUrl[0] = splitUrl[0].replace(/\/$/, '');

    const joinedUrl = splitUrl.join('?');
    const urlPrefix = this._getPrefixUrl(language)
    if (urlPrefix === '') {
      return joinedUrl;
    }

    return !joinedUrl.startsWith('/') && !isRootPath
      ? `${urlPrefix}/${joinedUrl}` : `/${urlPrefix}${joinedUrl}`
  }
  /**
   * Get locale/language from the provided url
   */
  getLocationLang(url?: string): string {
    const queryParamSplit = (url || this.location.path()).split(/[\?;]/);
    let pathSlices: string[] = [];
    if (queryParamSplit.length > 0) {
      pathSlices = queryParamSplit[0].split('/');
    }
    if (pathSlices.length > 1 && this.locales.indexOf(pathSlices[1]) !== -1) {
      return pathSlices[1];
    }
    if (pathSlices.length && this.locales.indexOf(pathSlices[0]) !== -1) {
      return pathSlices[0];
    }

    return null
  }
  /**
   * Strategy to choose between new or old queryParams
   * @param newExtras extras that contains new QueryParams
   * @param currentQueryParams current query params
   */
  chooseQueryParams(newExtras: NavigationExtras, currentQueryParams: Params) {
    let queryParamsObj: Params;
    if (newExtras && newExtras.queryParams) {
      queryParamsObj = newExtras.queryParams;
    } else if (currentQueryParams) {
      queryParamsObj = currentQueryParams;
    }
    return queryParamsObj;
  }
  /**
   * Format query params from object to string.
   * Exemple of result: `param=value&param2=value2`
   * @param params query params object
   */
  formatQueryParams(params: Params): string {
    return new HttpParams({ fromObject: params }).toString();
  }
  /**
   * Get translation key prefix from config
   */
  getPrefix(): string {
    return this.prefix;
  }
  /**
   * Get escape translation prefix from config
   */
  getEscapePrefix(): string {
    return this.escapePrefix;
  }

  translateRoute(path: string, language?: string): string {
    const queryParts = path.split('?');
    if (queryParts.length > 2) {
      throw Error('There should be only one query parameter block in the URL');
    }
    const pathSegments = queryParts[0].split('/');

    /** collect observables  */
    return pathSegments
      .map(async (part: string) => part.length ? await this._translateText(part, language) : part)
      .join('/') +
      (queryParts.length > 1 ? `?${queryParts[1]}` : '');
  }
  
  /**
   * Translate routes to selected language
   */
  translateRoutes(language: string, setCurrentLanguage: boolean = true): Observable<any> {
    return new Observable<any>((observer: Observer<any>) => {
      this._cachedLang = language;


      // Recreate the route
      if (!this._languageRouteList[language]) {
        this._languageRouteList[language] = {
          path: language,
          children: deepCopy(this._originalRoutes)
        }

        this._routes.unshift(this.currentLangRoute)
      }

      const translationHandler = (translations: any) => {
        this._activeTranslations = translations;

        const languageRoute = this.currentLangRoute
        if (languageRoute) {
          this._translateRouteTree(languageRoute.children, true, language);
          // if there is wildcard route and this is the current language
          if (setCurrentLanguage && this._wildcardRoute && this._wildcardRoute.redirectTo) {
            this._translateProperty(this._wildcardRoute, 'redirectTo', language);
          }
        } else {
          this._translateRouteTree(this._routes, true, language);
        }

        observer.next(void 0);
        observer.complete();
      }

      if (setCurrentLanguage) {
        this.translate.use(language).subscribe(translationHandler);
      } else {
        // Preload the route if it doesn't exist yet, then handle
        this._loadOtherTranslationPolyfiller(language).then(translationHandler)
      }
    });
  }

  initChildRoutes(routes: Routes) {
    this._translateRouteTree(routes);
    return routes;
  }


  /**
   * Check if value exists in locales list
   */
  private _returnIfInLocales(value: string): string {
    if (value && this.locales.indexOf(value) !== -1) {
      return value;
    }
    return null;
  }
  /**
   * Get user's language set in the browser
   */
  private _getBrowserLang(): string {
    return this._returnIfInLocales(this.translate.getBrowserLang());
  }
  private _getPrefixUrl(language?: Language) {
    language = language ?? this.currentLang

    if (this.settings.alwaysSetPrefix || language !== this.defaultLang) {
      return language ? language : this.defaultLang
    }

    return ''
  }
// Translating
  /**
   * Get translated value
   */
  private async _translateText(key: string, language?: Language): Promise<StrictTranslation> {
    if (this.escapePrefix && key.startsWith(this.escapePrefix)) {
      return key.replace(this.escapePrefix, '');
    } else {
      // Translate for the currently active language
      if (!this._activeTranslations) {
        return key;
      }
      const fullKey = this.prefix + key;
      if (language == null || language === this.currentLang) { // Translate text for the current language
        const res = this.translate.getParsedResult(fullKey);
        return res != null && res !== fullKey ? res : key;
      } else { // Translate text for another language
        const langTranslations = await this._loadOtherTranslationPolyfiller(language)
        const routeTranslation = getValue(langTranslations, fullKey)
        return routeTranslation == null || routeTranslation === fullKey ? key : routeTranslation
      }
    }
  }
  /**
   * Translate the route node and recursively call for all it's children
   */
  private _translateRouteTree(routes: Routes, isRootTree?: boolean, language?: Language): void {
    routes.forEach((route: Route) => {
      const skipRouteLocalization = (route.data && route.data['skipRouteLocalization']);
      const localizeRedirection = !skipRouteLocalization || skipRouteLocalization['localizeRedirectTo'];

      if (route.redirectTo && localizeRedirection && !(typeof route.redirectTo === 'function')) {
        const prefixLang = route.redirectTo.indexOf('/') === 0 || isRootTree;
        this._translateProperty(route, 'redirectTo', prefixLang
            ? (language ? language : this.currentLang) : undefined);
      }

      if (skipRouteLocalization) {
        return;
      }

      // Translate if not nullable, and not root or if root and not a language prefix path
      if (route.path !== null && route.path !== undefined &&
        (!isRootTree || this.locales.findIndex(x => x === route.path) === -1)) {
        this._translateProperty(route, 'path', language ?? this.currentLang);
      }
      if (route.children) {
        this._translateRouteTree(route.children);
      }
      if (route.loadChildren && (<any>route)._loadedRoutes?.length) {
        this._translateRouteTree((<any>route)._loadedRoutes);
      }
    });
  }

  /**
   * Translate property
   * If first time translation then add original to route data object
   */
  private _translateProperty(route: Route, property: string, language?: Language): void {
    // set property to data if not there yet
    const routeData: any = route.data = route.data || {};
    if (!routeData.localizeRouter) {
      routeData.localizeRouter = {};
    }
    if (!routeData.localizeRouter[property]) {
      routeData.localizeRouter = { ...routeData.localizeRouter, [property]: route[property] };
    }

    const result = this.translateRoute(routeData.localizeRouter[property], language);
    route[property] = language != null ? this.addPrefixToUrl(result, language) : result;
  }

// Caching
  /**
   * Cache value to local storage
   */
  private __cacheWithLocalStorage(value?: string): string {
    try {
      if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
        return;
      }
      if (value) {
        window.localStorage.setItem(this.settings.cacheName, value);
        return;
      }
      return this._returnIfInLocales(window.localStorage.getItem(this.settings.cacheName));
    } catch (e) {
      // weird Safari issue in private mode, where LocalStorage is defined but throws error on access
      return;
    }
  }
  /**
   * Cache value to session storage
   */
  private __cacheWithSessionStorage(value?: string): string {
    try {
      if (typeof window === 'undefined' || typeof window.sessionStorage === 'undefined') {
        return;
      }
      if (value) {
        window.sessionStorage.setItem(this.settings.cacheName, value);
        return;
      }
      return this._returnIfInLocales(window.sessionStorage.getItem(this.settings.cacheName));
    } catch (e) {
      return;
    }
  }
  /**
   * Cache value via cookies
   */
  private __cacheWithCookies(value?: string): string {
    try {
      if (typeof document === 'undefined' || typeof document.cookie === 'undefined') {
        return;
      }
      const name = encodeURIComponent(this.settings.cacheName);
      if (value) {
        let cookieTemplate = `${this.settings.cookieFormat}`;
        cookieTemplate = cookieTemplate
          .replace('{{value}}', `${name}=${encodeURIComponent(value)}`)
          .replace(/{{expires:?(\d+)?}}/g, (fullMatch, groupMatch) => {
            const days = groupMatch === undefined ? COOKIE_EXPIRY : parseInt(groupMatch, 10);
            const date: Date = new Date();
            date.setTime(date.getTime() + days * 86400000);
            return `expires=${date.toUTCString()}`;
          });

        document.cookie = cookieTemplate;
        return;
      }
      const regexp = new RegExp('(?:^' + name + '|;\\s*' + name + ')=(.*?)(?:;|$)', 'g');
      const result = regexp.exec(document.cookie);
      return decodeURIComponent(result[1]);
    } catch (e) {
      return // should not happen but better safe than sorry (can happen by using domino)
    }
  }

  /**
   * Get the handler for the configured cache mechanism
   */
  private _getCacheMechanismHandler() {
    if (this.settings.useCachedLang) {
      switch (this.settings.cacheMechanism) {
        case CacheMechanism.LocalStorage:
          return this.__cacheWithLocalStorage
        case CacheMechanism.SessionStorage:
          return this.__cacheWithSessionStorage
        case CacheMechanism.Cookie:
          return this.__cacheWithCookies
      }
    }

    return (value?: string) => undefined
  }

// Temporary
  private _loadOtherTranslationPolyfiller(language: Language): Promise<InterpolatableTranslationObject> {
    // TODO: Update to .getTranslations(language) once ngx-translate/core@17.1 releases
    // Source: https://github.com/ngx-translate/core/issues/1583#issuecomment-3337079967
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/dot-notation
    const store = (this.translate['store'] as TranslateStore)
    if (!store.hasTranslationFor(language)) {
      const exposedTranslateService = (this.translate as any)
      return firstValueFrom(exposedTranslateService.loadOrExtendLanguage(language) as Observable<InterpolatableTranslationObject>)
    }
    return Promise.resolve(store.getTranslations(language))
  }
}

/**
 * Manually set configuration
 */
export class ManualParserLoader extends LocalizeParser {

  /**
   * CTOR
   */
  constructor(translate: TranslateService,
    location: Location,
    settings: LocalizeRouterSettings,
    locales: string[] = ['en'], prefix: string = 'ROUTES.', escapePrefix: string = '',
    platformId: any) {
    super(translate, location, settings, platformId);
    this.locales = locales;
    this.prefix = prefix || '';
    this.escapePrefix = escapePrefix || '';
  }

  /**
   * Initialize or append routes
   */
  load(routes: Routes): Promise<any> {
    return new Promise((resolve: any) => {
      this.init(routes).then(resolve);
    });
  }
}

@Injectable()
export class DummyLocalizeParser extends LocalizeParser {
  load(routes: Routes): Promise<any> {
    return new Promise((resolve: any) => {
      this.init(routes).then(resolve);
    });
  }
}

// TEMP Polyfils until 17.1 ngx-translate/core arrives
function getValue(target, key) {
    const keys = key.split(".");
    key = "";
    do {
        key += keys.shift();
        const isLastKey = !keys.length;
        if (isDefinedAndNotNull(target)) {
            if (isDict(target) &&
                isDefined(target[key]) &&
                (isDict(target[key]) || Array.isArray(target[key]) || isLastKey)) {
                target = target[key];
                key = "";
                continue;
            }
            if (Array.isArray(target)) {
                const index = parseInt(key, 10);
                if (isDefined(target[index]) &&
                    (isDict(target[index]) || Array.isArray(target[index]) || isLastKey)) {
                    target = target[index];
                    key = "";
                    continue;
                }
            }
        }
        if (isLastKey) {
            target = undefined;
            continue;
        }
        key += ".";
    } while (keys.length);
    return target;
}
function isDefinedAndNotNull(value) {
    return typeof value !== "undefined" && value !== null;
}
function isDefined(value) {
    return value !== undefined;
}
function isDict(value) {
    return isObject(value) && !Array.isArray(value) && value !== null;
}
function isObject(value) {
    return typeof value === "object" && value !== null;
}