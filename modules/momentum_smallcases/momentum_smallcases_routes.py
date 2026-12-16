"""
CAPITAL DESK - MOMENTUM SMALLCASES ROUTE HANDLERS
Exposes endpoints for listing, creating, viewing, editing, and deleting Manual Momentum Indices.
"""

import logging
from flask import Blueprint, jsonify, request, render_template, session
from modules.momentum_smallcases.momentum_smallcases_store import (
    get_user_indices,
    get_user_index,
    create_user_index,
    update_user_index,
    delete_user_index,
    parse_stocks_input,
    get_combined_indices_list,
    get_user_strategies,
    get_user_strategies_summary,
    get_user_strategies_for_compare,
    get_user_strategy,
    get_strategy_capital_logs,
    create_user_strategy,
    list_saved_comparison_results,
    save_comparison_result,
    get_saved_comparison_result,
    lookup_saved_comparison_results_by_keys,
    delete_saved_comparison_result,
    update_user_strategy_settings,
    run_strategy_init,
    run_strategy_rebalance,
    run_strategy_all_rebalances,
    run_strategy_withdrawal,
    get_strategy_withdrawal_prices,
    start_async_execution_job,
    get_execution_job_status,
    get_strategy_consolidated_stocks,
    delete_user_strategy,
    reset_all_momentum_data,
)
from modules.momentum_smallcases.momentum_smallcases_chart import (
    start_performance_graph_job,
    get_performance_graph_job_status,
)

logger = logging.getLogger(__name__)

momentum_smallcases_bp = Blueprint("momentum_smallcases", __name__)
_login_required = None


def init_routes(login_required_fn=None):
    global _login_required
    if login_required_fn:
        _login_required = login_required_fn


def _require_auth(f):
    if _login_required:
        return _login_required(f)
    return f


@momentum_smallcases_bp.route("/momentum-smallcases", methods=["GET"])
def momentum_smallcases_page():
    return render_template("index.html", initial_tab="momentum-smallcases")


@momentum_smallcases_bp.route("/smallcase-baskets", methods=["GET"])
def smallcase_baskets_page():
    return render_template("index.html", initial_tab="smallcase-baskets")


@momentum_smallcases_bp.route("/api/momentum-smallcases/indices", methods=["GET"])
def list_indices_api():
    """Lists all manual indices for current user with summary stats."""
    try:
        user = session.get("username") or "admin"
        indices = get_user_indices(user)
        total_indices = len(indices)
        total_stocks = sum(idx.get("stock_count", len(idx.get("stocks", []))) for idx in indices)
        avg_stocks = round(total_stocks / total_indices, 1) if total_indices > 0 else 0

        summary = {
            "total_indices": total_indices,
            "total_stocks": total_stocks,
            "avg_stocks": avg_stocks,
            "last_updated": indices[0].get("updated_at") if indices else None
        }

        return jsonify({
            "success": True,
            "indices": indices,
            "summary": summary
        })
    except Exception as e:
        logger.error(f"Error listing momentum indices: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/indices", methods=["POST"])
def create_index_api():
    """Creates a new manual index."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        name = body.get("name")
        description = body.get("description", "")
        stocks_str = body.get("stocks", "")

        if not name or not str(name).strip():
            return jsonify({"success": False, "error": "Index name is required"}), 400

        new_index = create_user_index(
            name=name,
            description=description,
            stocks_str=stocks_str,
            username=user
        )
        sync_report = new_index.pop("sync_report", None) if isinstance(new_index, dict) else None
        return jsonify({
            "success": True,
            "index": new_index,
            "sync_report": sync_report,
            "message": "Manual Index created successfully"
        }), 201
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error creating momentum index: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/indices/<index_id>", methods=["GET"])
def get_index_api(index_id):
    """Retrieves a single manual index by ID with optional live quotes."""
    try:
        user = session.get("username") or "admin"
        enrich = request.args.get("enrich", "1").lower() in ("1", "true", "yes")
        idx = get_user_index(index_id, username=user, enrich_quotes=enrich)
        if not idx:
            return jsonify({"success": False, "error": "Manual Index not found"}), 404

        return jsonify({"success": True, "index": idx})
    except Exception as e:
        logger.error(f"Error getting momentum index '{index_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/indices/<index_id>", methods=["PUT"])
def update_index_api(index_id):
    """Updates an existing manual index."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        name = body.get("name")
        description = body.get("description", "")
        stocks_str = body.get("stocks", "")

        if not name or not str(name).strip():
            return jsonify({"success": False, "error": "Index name is required"}), 400

        updated_index = update_user_index(
            index_id=index_id,
            name=name,
            description=description,
            stocks_str=stocks_str,
            username=user
        )
        sync_report = updated_index.pop("sync_report", None) if isinstance(updated_index, dict) else None
        return jsonify({
            "success": True,
            "index": updated_index,
            "sync_report": sync_report,
            "message": "Manual Index updated successfully"
        })
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error updating momentum index '{index_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/indices/<index_id>", methods=["DELETE", "POST"])
@momentum_smallcases_bp.route("/api/momentum-smallcases/indices/<index_id>/delete", methods=["POST", "DELETE"])
def delete_index_api(index_id):
    """Deletes a manual index."""
    try:
        user = session.get("username") or "admin"
        ok = delete_user_index(index_id, username=user)
        if not ok:
            return jsonify({"success": False, "error": "Manual Index not found"}), 404

        return jsonify({"success": True, "message": "Manual Index deleted successfully"})
    except Exception as e:
        logger.error(f"Error deleting momentum index '{index_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/parse-stocks", methods=["POST"])
def parse_stocks_api():
    """Utility endpoint to test/preview parsed stocks input."""
    try:
        body = request.get_json(silent=True) or {}
        stocks_str = body.get("stocks", "")
        parsed = parse_stocks_input(stocks_str)
        return jsonify({"success": True, "count": len(parsed), "stocks": parsed})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


# ==============================================================================
# STRATEGY & CALCULATION ENDPOINTS
# ==============================================================================

def get_earliest_stock_price_month():
    try:
        import db_store
        if db_store.db is not None:
            col = db_store.db["stock_closing_prices"]
            doc = col.find_one({"start_date": {"$ne": None}}, sort=[("start_date", 1)], projection={"start_date": 1})
            if doc and doc.get("start_date"):
                from datetime import datetime
                d = datetime.strptime(str(doc["start_date"])[:10], "%Y-%m-%d")
                return d.strftime("%b %Y")
    except Exception:
        pass
    return "Jan 2013"


@momentum_smallcases_bp.route("/api/momentum-smallcases/indices-catalog", methods=["GET"])
def get_indices_catalog_api():
    """Returns all available indices: manual indices + official Nifty benchmark indices."""
    try:
        user = session.get("username") or "admin"
        catalog = get_combined_indices_list(user)
        earliest_month = get_earliest_stock_price_month()
        return jsonify({
            "success": True,
            "indices": catalog,
            "earliest_month": earliest_month
        })
    except Exception as e:
        logger.error(f"Error fetching indices catalog: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies", methods=["GET"])
def list_strategies_api():
    """
    Lists momentum smallcase strategies for current user.
    - Default (scope=summary): lightweight fields only (no runs[]/rankings) for fast dashboard load.
    - scope=compare: includes run valuation milestones, holdings symbols & transactions without rankings.
    - scope=full: complete legacy payload.
    """
    try:
        user = session.get("username") or "admin"
        scope = (request.args.get("scope") or "summary").strip().lower()
        if scope == "full":
            strategies = get_user_strategies(user)
        elif scope == "compare":
            strategies = get_user_strategies_for_compare(user)
        else:
            strategies = get_user_strategies_summary(user)

        total_strategies = len(strategies)
        active_strategies = sum(1 for s in strategies if s.get("status") == "ACTIVE")
        total_capital = sum(float(s.get("amount_to_invest", 0.0)) for s in strategies)
        total_value = sum(float(s.get("current_portfolio_value", s.get("amount_to_invest", 0.0))) for s in strategies)

        summary = {
            "total_strategies": total_strategies,
            "active_strategies": active_strategies,
            "total_capital": round(total_capital, 2),
            "total_portfolio_value": round(total_value, 2)
        }

        return jsonify({
            "success": True,
            "scope": scope,
            "strategies": strategies,
            "summary": summary
        })
    except Exception as e:
        logger.error(f"Error listing strategies: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies", methods=["POST"])
def create_strategy_api():
    """Creates a new Momentum Smallcase strategy."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        trim_existing = body.get("trim_existing")
        trading_days = body.get("trading_days_per_month")
        apply_tax = body.get("apply_tax", True)

        new_strat = create_user_strategy(
            name=body.get("name"),
            start_date=body.get("start_date"),
            index_id=body.get("index_id"),
            no_of_stocks=body.get("no_of_stocks"),
            exit_regime_ranking=body.get("exit_regime_ranking"),
            rebalance_day=body.get("rebalance_day"),
            amount_to_invest=body.get("amount_to_invest"),
            formula=body.get("formula"),
            username=user,
            trim_existing=trim_existing,
            trading_days_per_month=trading_days,
            apply_tax=apply_tax,
            selected_indices=body.get("selected_indices"),
        )
        return jsonify({"success": True, "strategy": new_strat, "message": "Momentum Smallcase created successfully"}), 201
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error creating strategy: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>", methods=["GET"])
def get_strategy_api(strategy_id):
    """Retrieves full details of a strategy (excluding lazy-loaded capital_logs)."""
    try:
        user = session.get("username") or "admin"
        strat = get_user_strategy(
            strategy_id,
            username=user,
            include_all_ranked=False,
            include_capital_logs=False,
        )
        if not strat:
            return jsonify({"success": False, "error": "Strategy not found"}), 404
        return jsonify({"success": True, "strategy": strat})
    except Exception as e:
        logger.error(f"Error getting strategy '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/consolidated-stocks", methods=["GET"])
def get_strategy_consolidated_stocks_api(strategy_id):
    """Retrieves consolidated participated stocks performance history for a strategy."""
    try:
        user = session.get("username") or "admin"
        data = get_strategy_consolidated_stocks(strategy_id, username=user)
        return jsonify({"success": True, "data": data})
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 404
    except Exception as e:
        logger.error(f"Error fetching consolidated stocks for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/export-ranked-excel", methods=["GET"])
@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/runs/<int:run_index>/export-ranked-excel", methods=["GET"])
def export_ranked_stocks_excel_api(strategy_id, run_index=None):
    """Exports an Excel workbook (.xlsx) containing ranked stocks."""
    try:
        from flask import send_file, request
        from modules.momentum_smallcases.momentum_smallcases_excel import export_ranked_stocks_to_bytes
        user = session.get("username") or "admin"
        scope = request.args.get("scope", "current").lower()
        filename, bio = export_ranked_stocks_to_bytes(strategy_id, run_index=run_index, username=user, scope=scope)
        return send_file(
            bio,
            as_attachment=True,
            download_name=filename,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 404
    except Exception as e:
        logger.error(f"Error exporting ranked stocks Excel for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/formula", methods=["PUT", "POST"])
def update_formula_api(strategy_id):
    """Updates formula and optional settings for a strategy."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        formula = body.get("formula")
        trim_existing = body.get("trim_existing")
        trading_days = body.get("trading_days_per_month")
        apply_tax = body.get("apply_tax")
        updated = update_user_strategy_settings(
            strategy_id,
            formula=formula,
            trim_existing=trim_existing,
            trading_days_per_month=trading_days,
            apply_tax=apply_tax,
            username=user
        )
        return jsonify({"success": True, "strategy": updated, "message": "Formula & settings updated successfully"})
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error updating formula for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/settings", methods=["PUT", "PATCH", "POST"])
def update_settings_api(strategy_id):
    """Updates settings (formula, trim_existing, trading_days_per_month) for a strategy."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        formula = body.get("formula")
        trim_existing = body.get("trim_existing")
        trading_days = body.get("trading_days_per_month")
        apply_tax = body.get("apply_tax")
        updated = update_user_strategy_settings(
            strategy_id,
            formula=formula,
            trim_existing=trim_existing,
            trading_days_per_month=trading_days,
            apply_tax=apply_tax,
            username=user
        )
        return jsonify({"success": True, "strategy": updated, "message": "Settings updated successfully"})
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error updating settings for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/run-init", methods=["POST"])
def run_init_api(strategy_id):
    """Executes initial portfolio calculation & allocation."""
    try:
        user = session.get("username") or "admin"
        if request.args.get("sync") == "1":
            updated = run_strategy_init(strategy_id, username=user)
            return jsonify({
                "success": True,
                "strategy": updated,
                "message": "Init execution completed successfully"
            })
        
        job_id = start_async_execution_job("INIT", strategy_id, username=user)
        return jsonify({
            "success": True,
            "async": True,
            "job_id": job_id,
            "message": "Init execution started"
        }), 202
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error running Init for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/run-rebalance", methods=["POST"])
def run_rebalance_api(strategy_id):
    """Executes rebalance calculation & allocation, with optional step-up capital and trim override."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        stepup = float(body.get("stepup_amount") or 0.0)
        trim_existing = body.get("trim_existing")
        apply_tax = body.get("apply_tax")
        
        if request.args.get("sync") == "1":
            updated = run_strategy_rebalance(strategy_id, stepup_amount=stepup, username=user, trim_existing=trim_existing, apply_tax=apply_tax)
            return jsonify({
                "success": True,
                "strategy": updated,
                "message": "Rebalance execution completed successfully"
            })
        
        job_id = start_async_execution_job("REBALANCE", strategy_id, username=user, stepup_amount=stepup, trim_existing=trim_existing, apply_tax=apply_tax)
        return jsonify({
            "success": True,
            "async": True,
            "job_id": job_id,
            "message": "Rebalance execution started"
        }), 202
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error running rebalance for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/withdrawal-prices", methods=["POST"])
def get_withdrawal_prices_api(strategy_id):
    """Fetches historical closing prices on the chosen withdrawal date plus valid rebalance date bounds."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        target_date_str = body.get("date")
        symbols = body.get("symbols")
        result = get_strategy_withdrawal_prices(
            strategy_id=strategy_id,
            target_date_str=target_date_str,
            symbols=symbols,
            username=user,
        )
        return jsonify(result)
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error fetching withdrawal prices for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/withdraw", methods=["POST"])
def withdraw_strategy_api(strategy_id):
    """Executes partial or full liquidation / withdrawal of holdings from a strategy."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        withdrawals = body.get("withdrawals") or body.get("items") or []
        comments = str(body.get("comments") or "").strip()
        withdraw_to = body.get("withdraw_to") or body.get("withdrawal_type") or "OUT_OF_WALLET"
        withdrawal_date = body.get("withdrawal_date") or body.get("date")

        if not withdrawals:
            return jsonify({"success": False, "error": "No withdrawal quantities provided."}), 400

        result = run_strategy_withdrawal(
            strategy_id=strategy_id,
            withdrawals=withdrawals,
            comments=comments,
            username=user,
            withdraw_to=withdraw_to,
            withdrawal_date=withdrawal_date,
        )
        return jsonify(result)
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error executing withdrawal for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/run-all", methods=["POST"])
def run_all_strategy_api(strategy_id):
    """Executes Init (if DRAFT) and all scheduled rebalances up to today (or specified cutoff date)."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        stepup = float(body.get("stepup_amount") or body.get("stepup_per_rebalance") or 0.0)
        up_to = body.get("up_to_date")
        trim_existing = body.get("trim_existing")
        apply_tax = body.get("apply_tax")
        
        if request.args.get("sync") == "1":
            result = run_strategy_all_rebalances(
                strategy_id=strategy_id,
                stepup_per_rebalance=stepup,
                up_to_date=up_to,
                username=user,
                trim_existing=trim_existing,
                apply_tax=apply_tax,
            )
            return jsonify({
                "success": True,
                "strategy": result["strategy"],
                "init_executed": result["init_executed"],
                "rebalances_executed": result["rebalances_executed"],
                "total_runs_executed": result["total_runs_executed"],
                "message": result["message"]
            })
        
        job_id = start_async_execution_job("RUN_ALL", strategy_id, username=user, stepup_per_rebalance=stepup, up_to_date=up_to, trim_existing=trim_existing, apply_tax=apply_tax)
        return jsonify({
            "success": True,
            "async": True,
            "job_id": job_id,
            "message": "Run All execution started"
        }), 202
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except RuntimeError as re:
        strat = get_user_strategy(strategy_id, username=user, include_all_ranked=False)
        return jsonify({
            "success": False,
            "strategy": strat,
            "error": str(re)
        }), 400
    except Exception as e:
        logger.error(f"Error running all rebalances for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/jobs/<job_id>", methods=["GET"])
def get_job_status_api(job_id):
    """Returns execution status for an async momentum job, safely reloading across workers."""
    user = session.get("username") or "admin"
    job = get_execution_job_status(job_id)
    if job:
        # Cross-worker poll: attach fresh strategy from storage if completed in peer worker
        if job.get("status") == "COMPLETED" and job.get("result") is None and job.get("strategy_id"):
            strat = get_user_strategy(job["strategy_id"], username=job.get("username") or user, include_all_ranked=False)
            if strat:
                job["result"] = {
                    "success": True,
                    "strategy": strat,
                    "message": "Execution completed."
                }
        return jsonify({"success": True, "job": job})

    strategy_id = request.args.get("strategy_id")
    min_runs = request.args.get("min_runs", type=int)
    if strategy_id:
        strat = get_user_strategy(strategy_id, username=user, include_all_ranked=False)
        if strat:
            runs_len = len(strat.get("runs") or [])
            completed_match = (runs_len >= min_runs) if min_runs is not None else (runs_len > 0)
            if completed_match:
                return jsonify({
                    "success": True,
                    "job": {
                        "id": job_id,
                        "status": "COMPLETED",
                        "strategy_id": strategy_id,
                        "result": {
                            "success": True,
                            "strategy": strat,
                            "message": "Execution already completed."
                        }
                    }
                })
    return jsonify({"success": False, "error": "Job not found"}), 404


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/performance-graph", methods=["POST"])
def start_performance_graph_api(strategy_id):
    """
    Starts an asynchronous background job to evaluate the performance graph.
    If already calculating for this smallcase, returns already_running=True with the existing job_id.
    """
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        force = bool(body.get("force_refresh", False))

        job_info = start_performance_graph_job(strategy_id, username=user, force_refresh=force)
        status_code = 200 if job_info.get("status") == "COMPLETED" or job_info.get("already_running") else 202
        return jsonify({
            "success": True,
            **job_info
        }), status_code
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error starting performance graph for strategy '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/performance-graph/jobs/<job_id>", methods=["GET"])
def get_performance_graph_job_api(job_id):
    """Returns execution status for an async performance graph job."""
    job = get_performance_graph_job_status(job_id)
    if not job:
        return jsonify({"success": False, "error": "Graph job not found"}), 404
    return jsonify({"success": True, "job": job})


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>", methods=["DELETE", "POST"])
@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/delete", methods=["POST", "DELETE"])
def delete_strategy_api(strategy_id):
    """Deletes a strategy."""
    try:
        user = session.get("username") or "admin"
        ok = delete_user_strategy(strategy_id, username=user)
        if not ok:
            return jsonify({"success": False, "error": "Strategy not found"}), 404
        return jsonify({"success": True, "message": "Strategy deleted successfully"})
    except Exception as e:
        logger.error(f"Error deleting strategy '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/resolve-stocks", methods=["POST"])
def resolve_stocks_api():
    """Resolves company names or tickers in raw input into official NSE symbols."""
    try:
        body = request.get_json(silent=True) or {}
        stocks_str = body.get("stocks", "")
        from modules.momentum_smallcases.symbol_resolver import resolve_stocks_summary
        summary = resolve_stocks_summary(stocks_str)
        return jsonify(summary)
    except Exception as e:
        logger.error(f"Error resolving stocks: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/reset-data", methods=["POST"])
def reset_momentum_data_api():
    """Cleans all momentum smallcases data so user can start fresh from scratch."""
    try:
        user = session.get("username") or "admin"
        res = reset_all_momentum_data(username=user)
        return jsonify(res)
    except Exception as e:
        logger.error(f"Error resetting momentum data: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices", methods=["POST"])
def compare_indices_api():
    """
    Simulates and compares multiple index universes in the same graph using only DB closing prices.
    Shared start_date and amount_to_invest, customizable per-index parameters.
    """
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        common_config = body.get("common") or {}
        index_configs = body.get("indices") or []

        from modules.momentum_smallcases.index_comparator import run_index_comparison_simulation
        res = run_index_comparison_simulation(common_config, index_configs, username=user)
        return jsonify(res)
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 200
    except BaseException as e:
        import traceback
        tb = traceback.format_exc()
        err_type = type(e).__name__
        err_msg = str(e).strip()
        print(f"[COMPARE_INDICES ERROR]: {err_type}: {err_msg}\n{tb}", flush=True)
        logger.error(f"Error comparing indices: {err_type}: {err_msg}\n{tb}")
        display_err = f"{err_type}: {err_msg}" if (not err_msg or err_msg.isdigit() or len(err_msg) <= 2) else err_msg
        return jsonify({"success": False, "error": display_err, "traceback": tb}), 200


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices/clear-cache", methods=["POST"])
def clear_compare_indices_cache_api():
    """Manually flushes the comparison simulation cache."""
    try:
        from modules.momentum_smallcases.index_comparator import clear_comparison_cache
        count = clear_comparison_cache()
        return jsonify({"success": True, "cleared_count": count, "message": "Comparison simulation cache cleared successfully."})
    except Exception as e:
        logger.error(f"Error clearing comparison cache: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices/saved", methods=["GET"])
def list_saved_compare_indices_api():
    """Lists metadata for saved Multi-Index Momentum Comparison results."""
    try:
        user = session.get("username") or "admin"
        saved = list_saved_comparison_results(username=user)
        return jsonify({
            "success": True,
            "saved": saved,
            "count": len(saved),
        })
    except Exception as e:
        logger.error(f"Error listing saved comparisons: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices/saved", methods=["POST"])
def save_compare_index_api():
    """Saves a simulated index comparison result into MongoDB (or JSON fallback)."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        common_cfg = body.get("common") or {}
        row_cfg = body.get("row") or {}
        result_obj = body.get("result") or {}
        res = save_comparison_result(common_cfg, row_cfg, result_obj, username=user)
        return jsonify({
            "success": True,
            "saved": res["saved"],
            "already_existed": res.get("already_existed", False),
            "message": f"Saved '{res['saved']['name']}'."
        }), (200 if res.get("already_existed") else 201)
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error saving comparison result: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices/saved/<saved_id>", methods=["GET"])
def get_saved_compare_index_api(saved_id):
    """Retrieves a single saved comparison result record (including chart points & KPIs)."""
    try:
        user = session.get("username") or "admin"
        doc = get_saved_comparison_result(saved_id, username=user)
        if not doc:
            return jsonify({"success": False, "error": "Saved comparison result not found"}), 404
        return jsonify({"success": True, "saved": doc})
    except Exception as e:
        logger.error(f"Error fetching saved comparison '{saved_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices/saved/<saved_id>", methods=["DELETE"])
def delete_saved_compare_index_api(saved_id):
    """Deletes a saved comparison result record by id."""
    try:
        user = session.get("username") or "admin"
        deleted = delete_saved_comparison_result(saved_id, username=user)
        if not deleted:
            return jsonify({"success": False, "error": "Saved comparison result not found"}), 404
        return jsonify({"success": True, "deleted_id": saved_id, "message": "Deleted saved comparison result."})
    except Exception as e:
        logger.error(f"Error deleting saved comparison '{saved_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/compare-indices/saved/lookup", methods=["POST"])
def lookup_saved_compare_indices_api():
    """Looks up saved comparison results matching any of the supplied canonical param_keys."""
    try:
        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        param_keys = body.get("param_keys") or []
        matches = lookup_saved_comparison_results_by_keys(param_keys, username=user)
        return jsonify({
            "success": True,
            "matches": matches,
            "count": len(matches),
        })
    except Exception as e:
        logger.error(f"Error looking up saved comparisons: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/tax-slabs", methods=["GET"])
def get_equity_tax_slabs_api():
    """Returns historical tax slabs from MongoDB collection 'equity_tax_slabs'."""
    try:
        import db_store
        category = (request.args.get("category") or "LISTED_EQUITY_STT").strip()
        slabs = db_store.load_equity_tax_slabs_db(category_code=category)
        return jsonify({
            "success": True,
            "collection": "equity_tax_slabs",
            "category_code": category,
            "slabs": slabs,
            "count": len(slabs),
        })
    except Exception as e:
        logger.error(f"Error fetching equity tax slabs: {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/tax-logs", methods=["GET"])
def get_strategy_tax_logs_api(strategy_id):
    """Returns equity tax state, calculation logs, per-FY FIFO trade details, and slabs for a strategy."""
    try:
        import db_store
        from modules.momentum_smallcases.equity_tax_calculator import normalize_tax_state
        user = session.get("username") or "admin"
        strat = get_user_strategy(strategy_id, username=user, include_all_ranked=False)
        if not strat:
            return jsonify({"success": False, "error": "Strategy not found"}), 404

        tax_state = normalize_tax_state(strat.get("tax_state"))
        tax_logs = list(strat.get("tax_logs") or [])

        # Enrich tax_logs with per-run trade_details if stored in run['tax_summary']
        runs_by_id = {r.get("run_id"): r for r in (strat.get("runs") or []) if isinstance(r, dict) and r.get("run_id")}
        enriched_logs = []
        for entry in tax_logs:
            item = dict(entry)
            rid = item.get("run_id")
            r_obj = runs_by_id.get(rid)
            if r_obj and isinstance(r_obj.get("tax_summary"), dict):
                fy_ass = r_obj["tax_summary"].get("fy_assessment")
                if isinstance(fy_ass, dict) and fy_ass.get("trade_details") is not None:
                    item["trade_details"] = fy_ass["trade_details"]
            enriched_logs.append(item)

        slabs = db_store.load_equity_tax_slabs_db(category_code="LISTED_EQUITY_STT")
        return jsonify({
            "success": True,
            "strategy_id": strategy_id,
            "strategy_name": strat.get("name"),
            "apply_tax": strat.get("apply_tax", True),
            "tax_state": tax_state,
            "tax_logs": enriched_logs,
            "tax_slabs": slabs,
        })
    except Exception as e:
        logger.error(f"Error fetching tax logs for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/capital-logs", methods=["GET"])
def get_strategy_capital_logs_api(strategy_id):
    """Lazy-loads Capital & Wallet Activity Logs for a strategy only when expanded."""
    try:
        user = session.get("username") or "admin"
        res = get_strategy_capital_logs(strategy_id, username=user)
        if res is None:
            return jsonify({"success": False, "error": "Strategy not found"}), 404
        logs = res.get("capital_logs") or []
        return jsonify({
            "success": True,
            "strategy_id": res.get("strategy_id") or strategy_id,
            "strategy_name": res.get("strategy_name"),
            "capital_logs": logs,
            "count": len(logs),
        })
    except Exception as e:
        logger.error(f"Error fetching capital logs for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# ==============================================================================
# OPTIONAL SEPARATE DAILY REBALANCE ROUTES (SAFE TO CUT ANY TIME)
# ==============================================================================
@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/daily-rebalance", methods=["GET"])
def get_daily_rebalance_api(strategy_id):
    """Fetches stored Daily Rebalance timeline for a strategy (after last monthly rebalance)."""
    try:
        from modules.momentum_smallcases.daily_rebalance import (
            DAILY_REBALANCE_ENABLED,
            get_strategy_daily_rebalances,
        )

        if not DAILY_REBALANCE_ENABLED:
            return jsonify({"success": True, "enabled": False, "runs": []})

        user = session.get("username") or "admin"
        res = get_strategy_daily_rebalances(strategy_id, username=user)
        return jsonify(res)
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 404 if "not found" in str(ve).lower() else 400
    except Exception as e:
        logger.error(f"Error loading daily rebalance for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/daily-rebalance", methods=["POST"])
def run_daily_rebalance_api(strategy_id):
    """Executes separate Daily Rebalance across trading days from last monthly rebalance up to today."""
    try:
        from modules.momentum_smallcases.daily_rebalance import (
            DAILY_REBALANCE_ENABLED,
            run_strategy_daily_rebalance,
        )

        if not DAILY_REBALANCE_ENABLED:
            return jsonify({"success": False, "enabled": False, "error": "Daily Rebalance is disabled."}), 404

        user = session.get("username") or "admin"
        body = request.get_json(silent=True) or {}
        up_to_date = body.get("up_to_date")
        res = run_strategy_daily_rebalance(strategy_id, username=user, up_to_date=up_to_date)
        return jsonify(res)
    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error(f"Error executing daily rebalance for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@momentum_smallcases_bp.route("/api/momentum-smallcases/strategies/<strategy_id>/daily-rebalance", methods=["DELETE"])
def delete_daily_rebalance_api(strategy_id):
    """Clears stored Daily Rebalance data for a strategy without affecting monthly runs."""
    try:
        from modules.momentum_smallcases.daily_rebalance import clear_strategy_daily_rebalances

        user = session.get("username") or "admin"
        clear_strategy_daily_rebalances(strategy_id, username=user)
        return jsonify({"success": True, "message": "Daily Rebalance cleared."})
    except Exception as e:
        logger.error(f"Error deleting daily rebalance for '{strategy_id}': {e}", exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500





