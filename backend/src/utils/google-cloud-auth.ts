
import { GoogleAuth } from 'google-auth-library';

const auth = new GoogleAuth();

export async function getGoogleIdentityToken(
    audience: string,
): Promise<string> {
    const client = await auth.getIdTokenClient(audience);
    const headers = await client.getRequestHeaders();

    const authorization = headers.get('Authorization');

    if (!authorization?.startsWith('Bearer ')) {
        throw new Error('Google identity token could not be generated');
    }

    return authorization.slice('Bearer '.length);
}
