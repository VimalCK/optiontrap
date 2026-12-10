import { tradeErrorMessage } from '@/services/positions';
import { placeMarketTrade, placedOrderMessage, placedOrderRefused, type OrderTrade } from '@/services/orders';
import { ToastColor, type ToastColorId } from '@/utils/uiEnums';

/** Places a Strategy card signal's paper market order and toasts the outcome (`label` names it: "BUY 25950CE"). */
export async function placeSignalTrade(trade: OrderTrade, label: string, onToast: (text: string, color: ToastColorId) => void): Promise<void> {
  try {
    const placed = await placeMarketTrade(trade);
    onToast(placedOrderMessage(placed, label), placedOrderRefused(placed) ? ToastColor.Red : ToastColor.Green);
  } catch (err) {
    onToast(tradeErrorMessage(err), ToastColor.Red);
  }
}
