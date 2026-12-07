# TurnNorth listing capture extension

This Chrome Manifest V3 prototype sends a Zillow property to an actively paired Buyer. A Realtor enters the URL, property ID, bedrooms, baths, and square footage. The URL must be an HTTPS Zillow property detail link. The sender and API validate the property ID against that URL.

## Configure sign-in

1. Run `npm run build --workspace=@turnnorth/extension` at the repository root.
2. In Chrome, open `chrome://extensions`, enable Developer mode, and load `apps/extension/dist` as an unpacked extension. Confirm that the ID is `feijodcclgjiohchoanbejaodbdpdicc`. The development public key keeps this ID stable across folders.
3. Set the GitHub environment variable `EXTENSION_REDIRECT_URL` or Terraform input `extension_redirect_url` to `https://feijodcclgjiohchoanbejaodbdpdicc.chromiumapp.org/`. The environment needs Google federation enabled. Provisioning produces `cognito_extension_client_id` in `terraform output -json app`. The extension has its own public Cognito client and uses the same Hosted UI hostname as the web app.
4. Rebuild with the following public configuration, then reload the unpacked extension in Chrome.

   ```sh
   EXTENSION_API_ORIGIN=https://your-turnnorth-domain \
   EXTENSION_COGNITO_DOMAIN=your-cognito-host.auth.us-east-1.amazoncognito.com \
   EXTENSION_COGNITO_CLIENT_ID=your-public-extension-client-id \
   npm run build --workspace=@turnnorth/extension
   ```

When configured, the Deploy workflow attaches a ready-to-load build named `turnnorth-chrome-<environment>`. Extract the ZIP and load the extracted folder unpacked. A manual build is useful for local development. The API reads the public extension client ID from `COGNITO_EXTENSION_CLIENT_ID`. `EXTENSION_API_ORIGIN` also accepts `http://localhost:<port>` and `http://127.0.0.1:<port>`.

## Try the flow

1. Create a TurnNorth Realtor account with Google on the web and make sure it has an active pairing with a Buyer. The Buyer menu comes from the same Household and pairing records as the portal.
2. Click the TurnNorth extension icon and select **Sign in with Google**. Use the Realtor account from step 1.
3. Enter a Zillow property and choose the Buyer. Select **Send to Buyer feed**. The chosen Buyer can open Buyer Home to see the sent property.

Sign-in uses the authorization-code flow with PKCE. The extension keeps only a short-lived access token in Chrome session storage. Its host permissions cover the TurnNorth API and Cognito, and listing capture is manual.

The URL field accepts `zillow.com` and `www.zillow.com`. For example, the fictional URL `https://www.zillow.com/homedetails/Example-Home/12345_zpid/` has property ID `12345`. Tracking parameters are dropped before saving. Repeating the same property for the same Household returns the existing feed item. The prototype stores a Zillow snapshot until the canonical listing model can resolve an address.
