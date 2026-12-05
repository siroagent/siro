import { mountShell } from "../shell";
import { mountHolderCheck } from "../home/holder";
import { mountBurns } from "./burns";
import "../shipped/shipped.css";
import "./siro.css";

mountShell("siro");
mountHolderCheck();
void mountBurns();
