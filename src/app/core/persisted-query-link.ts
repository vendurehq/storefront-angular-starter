import { ApolloLink, Observable } from '@apollo/client/core';
import { createPersistedQueryLink } from '@apollo/client/link/persisted-queries';
import { getMainDefinition } from '@apollo/client/utilities';
import { sha256 } from 'js-sha256';
import { DocumentNode, Kind, OperationDefinitionNode } from 'graphql';

// Vendure creates a session in order to answer these, and they are empty without one.
const SESSION_FIELDS = ['activeOrder', 'activeCustomer'];
// Queries for these belong to one visitor's session or order.
const POST_ONLY_FIELDS = [
    ...SESSION_FIELDS,
    'orderByCode',
    'eligibleShippingMethods',
    'eligiblePaymentMethods',
    'nextOrderStates',
];

export function operationOf(query: DocumentNode): { type: string; rootFields: string[] } {
    const { operation, selectionSet } = getMainDefinition(query) as OperationDefinitionNode;
    const rootFields = selectionSet.selections.flatMap(selection =>
        selection.kind === Kind.FIELD ? [selection.name.value] : [],
    );
    return { type: operation, rootFields };
}

/** Answers a session query locally while there is no token, so that no session is created. */
export function createAnonymousSessionLink(): ApolloLink {
    return new ApolloLink((operation, forward) => {
        const { type, rootFields } = operationOf(operation.query);
        const { headers } = operation.getContext();
        if (
            type === 'query' &&
            !headers?.has('Authorization') &&
            rootFields.every(field => SESSION_FIELDS.includes(field))
        ) {
            return Observable.of({ data: Object.fromEntries(rootFields.map(field => [field, null])) });
        }
        return forward(operation);
    });
}

/**
 * Sends queries as GET requests carrying only the SHA-256 of the document (automatic persisted
 * queries), so that HTTP caches can store the responses. A query the server does not know yet, or
 * cannot accept as a persisted query, is sent as a POST with the full document. Mutations are
 * always POST, as are requests with an auth token and session, checkout and order lookup queries.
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

    // A request with an auth token is never served from a shared cache, and an order code belongs
    // in a request body rather than a URL. Session and checkout queries are per visitor.
    return ApolloLink.split(
        operation => {
            const { type, rootFields } = operationOf(operation.query);
            return (
                type === 'query' &&
                !operation.getContext().headers?.has('Authorization') &&
                !rootFields.some(field => POST_ONLY_FIELDS.includes(field))
            );
        },
        ApolloLink.from([persistedQueryLink, httpOptionsLink]),
    );
}
