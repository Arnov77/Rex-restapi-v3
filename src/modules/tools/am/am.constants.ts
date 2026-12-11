/**
 * Constants reverse-engineered from the Alight Motion Android client.
 * These are the same values used by the standalone am.js tool; they are
 * pinned here so the API can act as the app when talking to Firebase and
 * the verifyPurchase Cloud Function.
 */
export const AM = {
  /** Firebase Web API key of the Alight Motion project. */
  apiKey: 'AIzaSyDtG1AU22ErnQD60AzBAcaknySiz9_CEq0',
  /** Legacy Identity Toolkit host — the key is restricted to this path. */
  identityBase: 'https://www.googleapis.com/identitytoolkit/v3/relyingparty',
  /** Play purchase verification endpoint. */
  verifyUrl: 'https://us-central1-alight-creative.cloudfunctions.net/verifyPurchase',

  productId: 'am.full.sub.annual.19q4',

  /**
   * Play Billing purchase token. This is a real receipt from one annual
   * subscription, not a generated value. It is replayed to verifyPurchase.
   */
  purchaseToken:
    'mmgaobamlahbbeccfplmbkbb.AO-J1OzqG0or_GJJIx-ms8GrTm-jaglCRfhQSRPUZKpl2YspYS-oN7_94uv8RC5vQbvd_Ios2pPDStZ2n7F0hLE3FiOU7HS3R6Fquulv5xLXFECSv4ctElw',

  /** Firebase Cloud Messaging instance token, sent by the app. */
  instanceIdToken:
    'cSDnCyp3T-uwp07z3tL86T:APA91bFkmvvsHw5nnqa1SBFci-99DRsKClLiETdRrVcJjS5yBx1v_FbCb1d8WhBuea_zmwnYBktyTIzcRhN4b6uNOUur9wPc0gKXmJDoZic0LhNq5V2s0xI',

  androidPackage: 'com.alightcreative.motion',
  androidCert: 'ECA6BF91B8715A6F810ED0BBFC65B6CD578F52A8',
  userAgent: 'dalvik/2.1.0 (linux; u; android 15; 23127pn0cc build/bp1a.250505.005)',
} as const;
