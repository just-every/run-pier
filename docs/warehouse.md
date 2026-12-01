# Transfers and counts

Stock moves between warehouses through a transit location you can see, and counts check a bin against the movements Pier recorded for it.

## Move stock between warehouses

In **Transfers**, **Dispatch available stock to transit** moves stock from a source bin into a transit location on its way to a destination bin. Stock in transit is not available. When some stock arrives, enter the physically received quantity in **Receive transfer** and choose **Record destination receipt**. Received units enter the destination bin; the remainder stays in transit and unavailable for sale. **Confirm full destination receipt** receives only the remainder. Repeating an interrupted action recovers its original result without moving stock twice.

## Count a bin

In **Counts**, choose the bin in **Capture bin count frontier** and **Begin count**. Pier remembers exactly which movements the count covers. Enter what is on the shelf in **Record physical quantities**, with the evidence or reason, and **Save physical count for review**.

If a quantity differs from the captured expectation, Counts shows **Awaiting recount**. Picks and stock movements are paused in that bin while work continues in other bins. Choose **Capture a recount** on the held count and enter a fresh physical quantity for every listed position, including zeros. A matching recount leaves stock quantities unchanged and opens the bin immediately when case checks are disabled and there is no open count case. With case checks enabled or an open count case, choose **Approve version … adjustment** to close the case and release the hold. When the recount still differs, approval posts the exact correction before releasing the hold. A movement after capture requires a fresh frontier before approval.
