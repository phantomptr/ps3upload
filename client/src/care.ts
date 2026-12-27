/** How many minutes the time here is ahead of UTC now. */
export const zoneHere = () => -new Date().getTimezoneOffset();
