"""Money asks in every plain chat, whatever its level (core/full_autonomy.py `spends`, core/permissions.py): a command, a
connected app's tool and a button of the computer. Everyday steps of a chat on Auto go on as before. The real gate; made-up names.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_money_asks.py
"""
import asyncio
import unittest
from types import SimpleNamespace

from bots_approvals_harness import ApprovalCase
from core import computer, permissions, tool_registry as registry
from core.session_manager import session_manager

PAYS = ("pay --to hollis --amount 184.50", "cd /tmp && pay --to hollis", "vercel domains buy garden.example",
        "stripe payment_intents create --amount 18450", "aws route53domains register-domain --domain-name garden.example",
        "curl https://api.stripe.com/v1/payment_intents -d amount=18450")
EVERYDAY = ("git status", "npm run build", "npm install stripe", "git checkout main", 'git commit -m "pay later"',
            "grep -rn payment src", 'grep -rn "stripe.*create" src', "python scripts/test_payment.py",
            "curl https://api.stripe.com/v1/balance")


PAYS += ("curl -X POST -d amount=1 https://api.stripe.com/v1/charges", 'bash -c "pay --to hollis"', "echo 'pay --to hollis' | sh",
         'powershell -Command "pay --to hollis"', "Invoke-RestMethod -Method Post -Uri https://api.stripe.com/v1/charges -Body $b",
         "note=$(pay --to hollis)", 'node -e "stripe.paymentIntents.create({amount: 5})"', "bash <<'EOF'\npay --to hollis\nEOF")
# Words about money in a text, a name or a file, and what a payment service does for nothing.
EVERYDAY += ("cat > list.md <<'EOF'\nbuy milk\npay the rent\nEOF", 'git commit -m "Stripe: create the webhook route"', "git commit -m 'Notes\n\npay later'",
             "git add src/purchase-form.tsx", "npx prettier --write src/purchase-page.tsx", "npx prettier --write src/paypal/send.ts",
             "cat > src/pay.ts <<'EOF'\nawait stripe.paymentIntents.create({})\nEOF", "stripe products create --name Tea", "echo 'stripe create'",
             "gh pr create --title 'Stripe refund page'", "python - <<'E'\npay = 5\nprint(pay)\nE", "mkdir -p stripe && npm run create", "code stripe/create.ts", "python purchase-orders.py", "npm run pay-tests", "cd pay && npm test",
             "aws s3 cp purchase-report.csv s3://box", "rg 'stripe.charges.create(' src", "stripe listen --forward-to localhost:3000")


FREE_TOOLS = """trade_review subscribe_calendar tip_calculator rent_calculator refund_policy wire_frame charge_battery trade_journal create_draft_order
add_book add_booking_note add_payment_method add_payment_method_note add_task archive_subscription assign_subscription
book_a_time book_meeting book_search cal_create_booking cancel_order cancel_subscription change_order change_plan_name
change_plan_title charge_level checkout_book checkout_branch complete_order_form create_booking create_calendar_event
create_checkout_form create_link create_order_note create_order_template create_payment_report create_plan
create_transfer_note create_webhook_subscription delete_payment deposit_file export_payments extend_session_timeout
generate_payment_report get_order get_purchase_quote git_checkout import_transactions list_orders
make_payment_schedule_note mark_order_shipped move_points order_by order_items process_refund_report purchase_history
refund_policy_lookup renew_session renew_token reserve_name search_bookings send_payment_reminder set_billing_address
set_order_status slack_send_message sort_order sort_orders start_plan start_session start_trial_notes
subscribe_newsletter subscribe_to_channel sync_subscriptions tag_order tip_of_day trade_notes transfer_file
transfer_ownership update_billing_email update_order_status update_payment_terms update_plan upgrade_dependencies
upgrade_plan_template wire_up_component withdraw_message"""
PAID_TOOLS = """buy_shipping_label purchase_label top_up_wallet swap_tokens buy_policy complete_draft_order buy_item purchase_items
purchase_frame buy_battery
add_funds book_flight book_hotel buy_credits buy_domain charge_card charge_customer checkout confirm_payment
create_charge create_checkout_session create_or_transfer_domain create_order create_payment create_payment_intent
create_payment_link create_payout create_subscription donate enable_autopay execute_trade issue_refund make_payment pay
buy_shipping_label purchase_label top_up_wallet pay_invoice place_bid place_order place_trade redeem_points refund_order refunds_create register_domain renew_domain
renew_subscription rent_car reserve_table send_money send_tip shop_place_order start_trial stripe_create_refund
submit_payment subscribe top_up transfer_funds update_subscription upgrade_plan wire_funds withdraw"""


PAYS += ("sudo -u hollis pay --to ada", "timeout 30 stripe payouts create --amount 5", "npx -y stripe payouts create --amount 5",
         "echo 5 | xargs -n 1 stripe payouts create --amount", "sudo -n pay --to ada", "vercel buy domain garden.example",
         "paypal send --to ada --amount 5")
EVERYDAY += ("timeout 60 npm test", "npx -y create-pay-app demo", "find . -name '*.py' | xargs -n 1 grep pay", "sudo -n true")


class MoneyAsks(ApprovalCase):
    def setUp(self):
        super().setUp()
        self.chat = session_manager.create_session()["id"]
        session_manager.set_permission_mode(self.chat, "auto")

    async def asked(self, tool, arguments, **more):
        """Whether a card showed; it is answered with no."""
        surface = f"chat:{self.chat}"
        permissions.open_channel(surface)
        going = asyncio.create_task(permissions.decide(surface=surface, tool=tool, arguments=arguments, is_admin=True, **more))
        for _ in range(200):
            await asyncio.sleep(.005)
            waiting = [one for one in permissions._pending.values() if not one.answer.done()]
            if waiting:
                self.assertIn("money", waiting[0].description)
                permissions.answer(waiting[0].id, waiting[0].choices[-1]["id"], None)
                self.assertNotEqual((await going).behavior, "allow")
                return True
            if going.done():
                self.assertEqual(going.result().behavior, "allow")
                return False
        self.fail("neither asked nor went")

    def test_a_command_that_pays_asks_on_auto(self):
        for tool in ("run_shell", "Bash"):
            for command in PAYS:
                self.assertTrue(asyncio.run(self.asked(tool, {"command": command})), (tool, command))
            for command in EVERYDAY:
                self.assertFalse(asyncio.run(self.asked(tool, {"command": command})), (tool, command))

    def test_an_app_that_moves_money_asks_on_auto(self):
        for tool in ("mcp__bank__send_money", "mcp__shop__checkout", "mcp__stay__book_hotel", "mcp__bank__withdraw"):
            self.assertTrue(asyncio.run(self.asked(tool, {}, connector_mode="ask")), tool)
        for tool in ("mcp__list__add_task", "mcp__git__checkout_branch", "mcp__orders__add_note", "mcp__orders__list_orders"):
            self.assertFalse(asyncio.run(self.asked(tool, {}, connector_mode="ask")), tool)

    def test_an_app_that_costs_nothing_goes_on(self):
        from core import full_autonomy
        for name in FREE_TOOLS.split():
            self.assertFalse(full_autonomy.spends(f"mcp__app__{name}", {}), name)
        for name in PAID_TOOLS.split():
            self.assertTrue(full_autonomy.spends(f"mcp__app__{name}", {}), name)
        self.assertFalse(full_autonomy.spends("mcp__git__checkout", {}))
        self.assertTrue(full_autonomy.spends("mcp__shop__cart", {"action": "checkout"}))
        self.assertFalse(full_autonomy.spends("mcp__shop__orders", {"action": "list"}))

    def test_no_tool_of_kairos_starts_to_ask_for_a_word_in_it(self):
        """Every built-in tool with every action it names, its texts full of money words. The paid request to Higgsfield asks; a command does too."""
        from core import full_autonomy

        def fill(schema, word):
            out = {}
            for key, part in (schema.get("properties") or {}).items():
                kind = part.get("type")
                out[key] = (part["enum"][0] if part.get("enum") else 1 if kind in ("integer", "number") else True if kind == "boolean" else
                            [word] if kind == "array" else fill(part, word) if kind == "object" else word)
            return out
        asked = set()
        for name, spec in registry._REGISTRY.items():
            parts = {key: part for key, part in ((spec.schema or {}).get("properties") or {}).items() if key not in ("command", "cmd")}
            schema = {"properties": parts}
            for word in ("Order the list by date", "Book a table on Friday", "Start the plan", "buy milk", "pay the rent", "checkout"):
                args = fill(schema, word)
                if name in full_autonomy.BRIDGES:
                    args["name"] = "list_things"
                calls = [args, *({**args, key: value} for key, part in parts.items() for value in part.get("enum") or ())]
                asked |= {name for call in calls if full_autonomy.spends(name, call)}
        self.assertEqual(asked, set())
        self.assertTrue(full_autonomy.spends("creative_tools", {"provider": "higgsfield", "name": "generate_image"}))
        self.assertFalse(full_autonomy.spends("creative_tools", {"provider": "higgsfield", "action": "tools"}))

    def test_one_question_and_no_standing_yes(self):
        from core import full_autonomy
        self.assertFalse(full_autonomy.spends("mcp__hive_mind__run_shell", {"command": "pay --to hollis"}), "run_shell asks itself")

        async def card():
            surface = f"chat:{self.chat}"
            permissions.open_channel(surface)
            going = asyncio.create_task(permissions.decide(surface=surface, tool="run_shell", arguments={"command": PAYS[0]}, is_admin=True))
            while not (waiting := [one for one in permissions._pending.values() if not one.answer.done()]):
                await asyncio.sleep(.005)
            permissions.answer(waiting[0].id, "once", "owner")
            return [one["id"] for one in waiting[0].choices], (await going).behavior
        self.assertEqual(asyncio.run(card()), (["once", "reject"], "allow"))

    def test_the_computer_leaves_buying_to_the_person(self):
        shop = SimpleNamespace(url="https://shop.example/x", title="Shop", owner=f"chat:{self.chat}")
        ctx = registry.ToolContext(session_id=self.chat, is_admin=True)
        press = lambda name: asyncio.run(computer.ComputerManager()._press_guard(
            shop, {"tag": "button", "role": "button", "label": name, "labels": [name], "text": name, "name": name}, ctx))
        for name in ("Buy now", "Start free trial", "Renew", "Book now", "Add funds", "€184.50", "Jetzt kaufen"):
            self.assertIn("Stopped before pressing", press(name) or "", name)
        self.assertIn("ask them to take over and press it", press("Renew"))
        for name in ("Continue", "Save", "Next", "Book a demo", "Payment history", "Upgrade guide", "Start trial run", "Renew book", "$0.00", "Plans",
                     "Create plan", "Add to cart", "Pricing", "Free trial notes"):
            self.assertIsNone(press(name), name)


if __name__ == "__main__":
    unittest.main()
