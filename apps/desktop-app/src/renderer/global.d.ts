import { BrowcallDesktopApi } from '../shared/ipc-api';

declare global {
  interface Window {
    browcall: BrowcallDesktopApi;
  }
}

export {};
