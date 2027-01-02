/**
 * The stores' ids, each its own type: a plain string is accepted where one is expected (a product writes them as
 * literals), and one kind of id is refused where another is.
 */
type Id<Kind extends string> = string & { readonly __id?: Kind };

/** The name a credential is stored under in the vault, not the credential. */
export type VaultKeyName = Id<"vault key">;
export type BundleId = Id<"bundle">;
export type AscKeyId = Id<"App Store Connect key">;
export type AscIssuerId = Id<"App Store Connect issuer">;
export type AscAppId = Id<"App Store Connect app">;
export type AscBuildId = Id<"App Store Connect build">;
export type AscVersionId = Id<"App Store Connect version">;
export type AscSubmissionId = Id<"App Store Connect review submission">;
export type PlayEditId = Id<"Play edit">;
