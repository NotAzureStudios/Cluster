/** "New packet" from anywhere opens the starters on the Packets page, whether or not it's showing yet. */
export const NEW_PACKET_EVENT = "cluster:new-packet";
let wanted = false;
export function askForNewPacket() { wanted = true; window.dispatchEvent(new Event(NEW_PACKET_EVENT)); }
export function takeNewPacket() { const value = wanted; wanted = false; return value; }
