# Faceless phone setup

Use the Faceless HTTPS page at `/connect/firecrawl`. Paste only a Firecrawl
key into its masked field and tap **Send securely**. The page displays a
six-group public receipt ID only after Faceless has stored a temporary
encrypted copy for up to 30 minutes. Return only that ID to the operator
through the owner's existing private ChatGPT conversation. The phone can
close immediately after copying the ID. It is never necessary to share an
API key, password, browser cookie or screenshot.

## Operator procedure

1. Confirm that the owner sent the 6 groups of 4 hexadecimal characters for
   this request. Normalize by removing the five dashes and converting the
   24 hexadecimal digits to lowercase. The ID is a receipt locator. It does
   not grant access. Only the authenticated deployment operator can approve.
2. Check the Faceless production web service, the latest deployment, the
   absence of pending changes or an environment-managed FIRECRAWL_API_KEY,
   and the recent encrypted handoff event. If an earlier phone challenge
   (four groups) was abandoned, the current owner's new receipt supersedes
   that challenge. Do not replace an unrelated in-progress approval.
3. Set only the web service variable FIRECRAWL_PAIR_APPROVAL to
   `'pending:' + id + ':' + (Date.now() + 20 * 60_000)`
   using the normalized ID and a 13-digit Unix timestamp in milliseconds.
   The authenticated Railway connection must deploy that variable. Neither
   the public page nor a status cookie can approve a submission.
4. The co-located worker processes the approved receipt at boot. Wait for
   `[studio-check] Firecrawl phone pairing verified and stored` on this
   deployment. This confirms credit verification and encrypted activation.
   The message that reports the temporary hold alone does not confirm a live
   connection. Approval cannot replace an active credential. Seeing a
   verification error is not permission to enable production or publishing.
5. A matching cookie restores the pending receipt and lets the phone check
   success after a reload. Closing the browser or losing the cookie cannot
   prevent server-side processing. Expired unapproved records disappear.
   On activation, the pending envelope is atomically replaced by a receipt.
   Replaying approval cannot restore a disconnected key.

For previously opened pages only, four groups of four characters refer to
a tab-bound challenge. That flow requires the original live tab. It is
incompatible with the six-group receipt format. Never treat a four-group
challenge as evidence that the server has received a key.

Keep the existing owner-protected management screen at `/settings/firecrawl`
for checking credits or disconnecting. A credit check requires usage-read,
and the separate research operation needs search permissions.
