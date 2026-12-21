import { mountShell } from "../shell";
import { mountHolderCheck } from "../home/holder";
import { mountBurns } from "./burns";
import { mountSwap } from "./swap";
import "../shipped/shipped.css";
import "./siro.css";

mountShell("siro");
mountHolderCheck();
mountSwap();
void mountBurns();
