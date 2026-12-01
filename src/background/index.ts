import { createBackground } from './handlers';
import { Store, chromeLocalKV } from '../shared/storage';

const bg = createBackground({ store: new Store(chromeLocalKV), fetch: (input, init) => fetch(input, init) });
// Release products left on "syncing" by a previous worker that was stopped mid-send.
void bg.recoverInterrupted();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only accept messages from this extension's own pages and content scripts.
  if (sender.id !== chrome.runtime.id) return false;
  bg.handle(msg).then(sendResponse);
  return true; // async response
});
