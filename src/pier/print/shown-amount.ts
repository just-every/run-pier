import { amountText } from "../money";

/** Money as a customer or carrier reads it; wording such as "Not priced" stays as it is. */
export const shownAmount = (value: string) => /^-?\d+(\.\d+)?$/.test(value) ? amountText(value) : value;
