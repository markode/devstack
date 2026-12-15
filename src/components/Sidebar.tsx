/**
 * Compatibility shim — the v0.4 shell uses NavRail.
 * Tests and older fixtures may still import Sidebar.
 */
export { NavRail as Sidebar, type PrimaryNavId } from "./NavRail";
