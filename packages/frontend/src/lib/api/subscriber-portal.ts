import axios from 'axios';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

// Public: the buyer is identified by the signed token of their link
const publicClient = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

export const subscriberPortalApi = {
  /** Fresh Stripe customer portal URL for the subscription of the link. */
  async openSession(token: string) {
    const { data } = await publicClient.get<{ url: string }>(
      `/subscriber-portal/session/${encodeURIComponent(token)}`,
    );
    return data;
  },
};
