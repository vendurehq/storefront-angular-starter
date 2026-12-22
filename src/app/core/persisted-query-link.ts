import { ApolloLink } from '@apollo/client/core';
import { createPersistedQueryLink } from '@apollo/client/link/persisted-queries';
import { getMainDefinition } from '@apollo/client/utilities';
import { sha256 } from 'js-sha256';

/**
 * Sends queries as GET requests carrying only the SHA-256 of the document (automatic persisted
 * queries), so that HTTP caches can store the responses. A query the server does not know yet, or
 * cannot accept as a persisted query, is sent as a POST with the full document. Mutations are
 * always POST.
 */
export function createPersistedGetLink(): ApolloLink {
    // The hash is computed synchronously: server-side rendering does not wait for Web Crypto.
    const persistedQueryLink = createPersistedQueryLink({
        sha256: (document: string) => sha256(document),
        useGETForHashedQueries: true,
    });
    // The persisted query link describes the request in `context.http` and `context.fetchOptions`,
    // but the apollo-angular HttpLink reads `method`, `includeQuery` and `includeExtensions` from
    // the context itself. Every option is assigned on each pass, so a retried query does not stay
    // a GET.
    const httpOptionsLink = new ApolloLink((operation, forward) => {
        const { http, fetchOptions } = operation.getContext();
        operation.setContext({
            method: fetchOptions?.method ?? 'POST',
            includeQuery: http?.includeQuery ?? true,
            includeExtensions: http?.includeExtensions ?? false,
        });
        return forward(operation);
    });

    return ApolloLink.split(
        ({ query }) => {
            const definition = getMainDefinition(query);
            return definition.kind === 'OperationDefinition' && definition.operation === 'query';
        },
        ApolloLink.from([persistedQueryLink, httpOptionsLink]),
    );
}
