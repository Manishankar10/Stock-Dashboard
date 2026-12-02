from modules.common.ai_prompt_manager import (
    get_ai_prompts,
    save_ai_prompts,
    get_default_ai_prompt,
    verify_prompt_with_gemini,
    PROMPT_METADATA,
    DEFAULT_AI_PROMPTS
)
from modules.common.system_settings import get_system_settings, update_system_settings
import os
from modules.common.ist_datetime import format_ist_standard, today_ist_str, now_ist
import io
import zipfile
import json
import datetime
from flask import Blueprint, render_template, request, jsonify, session, redirect, url_for, send_file
from werkzeug.security import generate_password_hash, check_password_hash
from modules.common.auth_utils import (
    load_users,
    save_users,
    log_login_event,
    login_required,
    admin_required
)
from modules.common.data_paths import (
    BASE_DATA_DIR,
    APP_DATA_DIR,
    USER_DATA_DIR,
    LOGS_FILE,
    USERS_EXAMPLE_FILE
)
from modules.common.external_api_logger import (
    get_external_api_logs,
    get_external_api_logs_paginated,
    get_external_api_stats,
    delete_all_external_api_logs,
    EXTERNAL_LOGS_DIR,
    EXTERNAL_LOGS_INDEX
)

auth_admin_bp = Blueprint("auth_admin", __name__)

def _get_user_dependencies():
    from modules.watchlist.watchlist_routes import load_data, save_data, get_user_watchlist_file
    from modules.portfolio.portfolio_routes import load_portfolios, save_portfolios, load_user_transactions, save_user_transactions, get_user_portfolio_file
    from modules.alerts.alerts_routes import load_user_alerts, save_user_alerts
    from modules.smallcases import load_user_smallcases, save_user_smallcases
    from modules.momentum_smallcases import load_user_momentum_smallcases, save_user_momentum_smallcases
    return {
        "load_data": load_data,
        "save_data": save_data,
        "load_portfolios": load_portfolios,
        "save_portfolios": save_portfolios,
        "load_user_transactions": load_user_transactions,
        "save_user_transactions": save_user_transactions,
        "load_user_alerts": load_user_alerts,
        "save_user_alerts": save_user_alerts,
        "load_user_smallcases": load_user_smallcases,
        "save_user_smallcases": save_user_smallcases,
        "load_user_momentum_smallcases": load_user_momentum_smallcases,
        "save_user_momentum_smallcases": save_user_momentum_smallcases,
        "get_user_watchlist_file": get_user_watchlist_file,
        "get_user_portfolio_file": get_user_portfolio_file,
    }


def _init_user_stores(username):
    """Lazily initialize/warm user watchlists and portfolios on login or registration."""
    deps = _get_user_dependencies()
    deps["load_data"](username)
    deps["load_portfolios"](username)

@auth_admin_bp.route("/login")
def login_page():
    if "username" in session:
        return redirect(url_for("index"))
    return render_template("login.html")

@auth_admin_bp.route("/register")
def register_page():
    if "username" in session:
        return redirect(url_for("index"))
    return render_template("register.html")

@auth_admin_bp.route("/insights")
@login_required
def insights_page():
    return render_template("index.html", initial_tab="insights")

@auth_admin_bp.route("/api/login", methods=["POST"])
def api_login():
    data = request.json or {}
    username = data.get("username", "").strip().lower()
    password = data.get("password", "")

    if not username or not password:
        return jsonify({"error": "Username and password are required"}), 400

    users = load_users()
    if username not in users or not check_password_hash(users[username]["password_hash"], password):
        log_login_event(username, "Failed (Bad Credentials)")
        return jsonify({"error": "Invalid username or password"}), 401

    session.permanent = True
    session["username"] = username

    # Update login stats
    users[username]["last_login"] = format_ist_standard()
    users[username]["login_count"] = users[username].get("login_count", 0) + 1
    save_users(users)

    # Lazily initialize/warm logged-in user's watchlist & portfolio stores
    _init_user_stores(username)

    log_login_event(username, "Success")
    is_admin = users[username].get("is_admin", False) or users[username].get("role") == "admin"
    return jsonify({"success": True, "message": "Logged in successfully!", "username": username, "is_admin": is_admin})

@auth_admin_bp.route("/api/register", methods=["POST"])
def api_register():
    data = request.json or {}
    username = data.get("username", "").strip()
    password = data.get("password", "")

    if not username or not password:
        return jsonify({"error": "Username and password are required"}), 400

    if len(username) < 3:
        return jsonify({"error": "Username must be at least 3 characters long"}), 400
    if len(password) < 4:
        return jsonify({"error": "Password must be at least 4 characters long"}), 400

    safe_username = username.lower()
    users = load_users()
    if safe_username in users:
        return jsonify({"error": "Username already exists. Please log in or choose a different name."}), 400

    is_first = len(users) == 0
    is_admin = is_first or (safe_username == "admin")

    users[safe_username] = {
        "username": username,
        "password_hash": generate_password_hash(password),
        "plain_password": password,
        "role": "admin" if is_admin else "user",
        "is_admin": is_admin,
        "created_at": format_ist_standard(),
        "last_login": format_ist_standard(),
        "login_count": 1
    }
    save_users(users)

    # Initialize user-specific watchlist & portfolio files
    _init_user_stores(safe_username)

    session.permanent = True
    session["username"] = safe_username
    log_login_event(safe_username, "Registered & Logged In")
    return jsonify({"success": True, "message": "Registration successful!", "username": safe_username, "is_admin": is_admin})

@auth_admin_bp.route("/logout")
@auth_admin_bp.route("/api/logout", methods=["GET", "POST"])
def logout():
    session.clear()
    if request.path.startswith("/api/"):
        return jsonify({"success": True, "message": "Logged out successfully"})
    return redirect(url_for("login_page"))


# Dedicated Admin Dashboard Routes & APIs
@auth_admin_bp.route("/admin")
@admin_required
def admin_page():
    return render_template("admin/admin.html")

@auth_admin_bp.route("/api/admin/stats", methods=["GET"])
@admin_required
def admin_stats():
    users = load_users()
    total_users = len(users)
    total_watchlists = 0
    total_portfolios = 0
    total_holdings_count = 0
    total_capital_deployed = 0.0

    for uname in users.keys():
        w_data = _get_user_dependencies()["load_data"](uname)
        p_data = _get_user_dependencies()["load_portfolios"](uname)
        total_watchlists += len(w_data)
        total_portfolios += len(p_data)
        p_list = p_data.values() if isinstance(p_data, dict) else (p_data if isinstance(p_data, list) else [])
        for holdings in p_list:
            if isinstance(holdings, list):
                total_holdings_count += len(holdings)
                for item in holdings:
                    if isinstance(item, dict):
                        qty = item.get("quantity", 0)
                        price = item.get("buy_price", 0)
                        total_capital_deployed += (qty * price)

    logs = []
    if os.path.exists(LOGS_FILE):
        try:
            with open(LOGS_FILE, "r") as f:
                logs = json.load(f)
        except Exception:
            pass

    return jsonify({
        "total_users": total_users,
        "total_watchlists": total_watchlists,
        "total_portfolios": total_portfolios,
        "total_holdings_count": total_holdings_count,
        "total_capital_deployed": round(total_capital_deployed, 2),
        "logs_count": len(logs),
        "system_status": "Healthy & Operational"
    })

@auth_admin_bp.route("/api/admin/users", methods=["GET"])
@admin_required
def admin_get_users():
    users = load_users()
    user_list = []
    for uname, record in users.items():
        w_data = _get_user_dependencies()["load_data"](uname)
        p_data = _get_user_dependencies()["load_portfolios"](uname)
        capital = 0.0
        h_count = 0
        p_list = p_data.values() if isinstance(p_data, dict) else (p_data if isinstance(p_data, list) else [])
        for holdings in p_list:
            if isinstance(holdings, list):
                h_count += len(holdings)
                for item in holdings:
                    if isinstance(item, dict):
                        capital += (item.get("quantity", 0) * item.get("buy_price", 0))

        user_list.append({
            "username": record.get("username", uname),
            "safe_username": uname,
            "plain_password": record.get("plain_password", "admin123" if uname in ("admin", "manishankar10") else "••••••••"),
            "role": record.get("role", "admin" if record.get("is_admin") else "user"),
            "is_admin": record.get("is_admin", False) or record.get("role") == "admin",
            "created_at": record.get("created_at", "N/A"),
            "last_login": record.get("last_login", "Never"),
            "login_count": record.get("login_count", 0),
            "watchlists_count": len(w_data),
            "portfolios_count": len(p_data),
            "holdings_count": h_count,
            "capital_deployed": round(capital, 2)
        })

    return jsonify(user_list)

@auth_admin_bp.route("/api/admin/users/<target_username>", methods=["GET"])
@admin_required
def admin_get_user_detail(target_username):
    target_username = target_username.lower()
    users = load_users()
    if target_username not in users:
        return jsonify({"error": "User not found"}), 404

    record = users[target_username]
    w_data = _get_user_dependencies()["load_data"](target_username)
    p_data = _get_user_dependencies()["load_portfolios"](target_username)

    return jsonify({
        "username": record.get("username", target_username),
        "plain_password": record.get("plain_password", "admin123" if target_username in ("admin", "manishankar10") else "••••••••"),
        "role": record.get("role", "admin" if record.get("is_admin") else "user"),
        "is_admin": record.get("is_admin", False) or record.get("role") == "admin",
        "created_at": record.get("created_at", "N/A"),
        "last_login": record.get("last_login", "Never"),
        "login_count": record.get("login_count", 0),
        "watchlists": w_data,
        "portfolios": p_data
    })

@auth_admin_bp.route("/api/admin/users/<target_username>/reset_password", methods=["POST"])
@admin_required
def admin_reset_password(target_username):
    target_username = target_username.lower()
    users = load_users()
    if target_username not in users:
        return jsonify({"error": "User not found"}), 404

    new_password = request.json.get("new_password", "").strip()
    if not new_password or len(new_password) < 4:
        return jsonify({"error": "Password must be at least 4 characters long"}), 400

    users[target_username]["password_hash"] = generate_password_hash(new_password)
    users[target_username]["plain_password"] = new_password
    save_users(users)
    return jsonify({"success": True, "message": f"Password for '{target_username}' reset successfully to '{new_password}'!"})

@auth_admin_bp.route("/api/admin/users/<target_username>/toggle_admin", methods=["POST"])
@admin_required
def admin_toggle_role(target_username):
    target_username = target_username.lower()
    users = load_users()
    if target_username not in users:
        return jsonify({"error": "User not found"}), 404

    current_is_admin = users[target_username].get("is_admin", False) or users[target_username].get("role") == "admin"
    new_status = not current_is_admin
    users[target_username]["is_admin"] = new_status
    users[target_username]["role"] = "admin" if new_status else "user"
    save_users(users)

    return jsonify({
        "success": True, 
        "message": f"Updated role for '{target_username}' to {'Admin' if new_status else 'User'}",
        "is_admin": new_status
    })

@auth_admin_bp.route("/api/admin/users/<target_username>", methods=["DELETE"])
@admin_required
def admin_delete_user(target_username):
    target_username = target_username.lower()
    if target_username == session.get("username"):
        return jsonify({"error": "You cannot delete your own active admin account!"}), 400

    users = load_users()
    if target_username not in users:
        return jsonify({"error": "User not found"}), 404

    del users[target_username]
    save_users(users)

    w_file = _get_user_dependencies()["get_user_watchlist_file"](target_username)
    p_file = _get_user_dependencies()["get_user_portfolio_file"](target_username)
    if os.path.exists(w_file):
        try: os.remove(w_file)
        except Exception: pass
    if os.path.exists(p_file):
        try: os.remove(p_file)
        except Exception: pass

    return jsonify({"success": True, "message": f"User '{target_username}' deleted successfully."})

@auth_admin_bp.route("/api/admin/logs", methods=["GET"])
@admin_required
def admin_get_logs():
    logs = []
    if os.path.exists(LOGS_FILE):
        try:
            with open(LOGS_FILE, "r") as f:
                logs = json.load(f)
        except Exception:
            logs = []
    return jsonify(logs)


@auth_admin_bp.route("/api/admin/external_api_logs", methods=["GET"])
@admin_required
def admin_get_external_api_logs():
    page = request.args.get("page", 1, type=int)
    limit = request.args.get("limit", 20, type=int)
    search = request.args.get("search", None)
    method = request.args.get("method", None)
    domain = request.args.get("domain", None) or request.args.get("target", None)
    sort_by = request.args.get("sort_by", "timestamp")
    order = request.args.get("order", "desc")
    result = get_external_api_logs_paginated(
        page=page,
        limit=limit,
        search=search,
        method=method,
        domain=domain,
        sort_by=sort_by,
        order=order
    )
    stats = get_external_api_stats()
    return jsonify({
        "success": True,
        "logs": result["logs"],
        "pagination": {
            "page": result["page"],
            "limit": result["limit"],
            "total_count": result["total_count"],
            "total_pages": result["total_pages"],
            "has_next": result["has_next"],
            "has_prev": result["has_prev"]
        },
        "stats": stats,
        "domains": result["domains"]
    })


@auth_admin_bp.route("/api/admin/external_api_logs/clear", methods=["POST", "DELETE"])
@admin_required
def admin_clear_external_api_logs():
    result = delete_all_external_api_logs()
    return jsonify(result)


@auth_admin_bp.route("/api/admin/external_api_logs/export", methods=["GET"])
@admin_required
def admin_export_external_api_logs():
    logs = get_external_api_logs(limit=0)
    return jsonify(logs)


@auth_admin_bp.route("/api/admin/external_api_logs/<log_id>", methods=["GET"])
@admin_required
def admin_get_external_api_log_detail(log_id):
    safe_id = os.path.basename(log_id)
    if not safe_id.endswith(".json"):
        safe_id = f"{safe_id}.json"
    file_path = os.path.join(EXTERNAL_LOGS_DIR, safe_id)
    if not os.path.exists(file_path):
        return jsonify({"error": "Log file not found"}), 404
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return jsonify({"success": True, "log": data})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@auth_admin_bp.route("/api/admin/system_settings", methods=["GET"])
@admin_required
def admin_get_system_settings():
    return jsonify({
        "success": True,
        "settings": get_system_settings()
    })

@auth_admin_bp.route("/api/admin/system_settings", methods=["POST"])
@admin_required
def admin_save_system_settings():
    data = request.get_json(silent=True) or {}
    try:
        updated = update_system_settings(data)
        return jsonify({
            "success": True,
            "message": "System settings saved successfully.",
            "settings": updated
        })
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"Failed to save system settings: {str(e)}"}), 500

@auth_admin_bp.route("/api/admin/ai_prompts", methods=["GET"])
@admin_required
def admin_get_ai_prompts():
    """Retrieve all current AI prompts and metadata."""
    return jsonify({
        "success": True,
        "prompts": get_ai_prompts(),
        "defaults": DEFAULT_AI_PROMPTS,
        "metadata": PROMPT_METADATA
    })

@auth_admin_bp.route("/api/admin/ai_prompts", methods=["POST"])
@admin_required
def admin_save_ai_prompts():
    """Save updated AI prompts to system settings."""
    data = request.get_json(silent=True) or {}
    prompts = data.get("prompts") or {}
    try:
        updated = save_ai_prompts(prompts)
        return jsonify({
            "success": True,
            "message": "AI prompts saved successfully.",
            "prompts": updated
        })
    except Exception as e:
        return jsonify({"error": f"Failed to save AI prompts: {str(e)}"}), 500

@auth_admin_bp.route("/api/admin/ai_prompts/verify", methods=["POST"])
@admin_required
def admin_verify_ai_prompt():
    """Verify an AI prompt with Gemini and suggest resolutions for any issues."""
    data = request.get_json(silent=True) or {}
    prompt_type = str(data.get("prompt_type") or "feeds").strip()
    prompt_text = str(data.get("prompt_text") or "").strip()

    if not prompt_text:
        return jsonify({
            "success": False,
            "error": "Prompt text cannot be empty."
        }), 400

    result = verify_prompt_with_gemini(prompt_type, prompt_text)
    return jsonify(result)

@auth_admin_bp.route("/api/admin/ai_prompts/reset", methods=["POST"])
@admin_required
def admin_reset_ai_prompt():
    """Reset a prompt (or all prompts) to recommended default."""
    data = request.get_json(silent=True) or {}
    prompt_type = data.get("prompt_type")
    current = get_ai_prompts()
    if prompt_type and prompt_type in DEFAULT_AI_PROMPTS:
        current[prompt_type] = DEFAULT_AI_PROMPTS[prompt_type]
    elif prompt_type == "all":
        current = dict(DEFAULT_AI_PROMPTS)
    save_ai_prompts(current)
    return jsonify({
        "success": True,
        "message": "Prompt(s) reset to recommended default.",
        "prompts": current
    })

@auth_admin_bp.route("/api/system_settings", methods=["GET"])
@login_required
def get_public_system_settings():
    return jsonify({
        "success": True,
        "settings": get_system_settings()
    })

@auth_admin_bp.route("/api/admin/system_backup/export", methods=["GET"])
@admin_required
def admin_export_system_backup():
    users = load_users()
    user_data_map = {}
    for uname in users.keys():
        user_data_map[uname] = {
            "watchlists": _get_user_dependencies()["load_data"](uname),
            "portfolios": _get_user_dependencies()["load_portfolios"](uname),
            "transactions": _get_user_dependencies()["load_user_transactions"](uname),
            "alerts": _get_user_dependencies()["load_user_alerts"](uname),
            "smallcases": _get_user_dependencies()["load_user_smallcases"](uname),
            "momentum_smallcases": _get_user_dependencies()["load_user_momentum_smallcases"](uname)
        }
    
    backup_data = {
        "users": users,
        "user_data": user_data_map,
        "system_settings": get_system_settings(),
        "exported_at": format_ist_standard()
    }
    response = jsonify(backup_data)
    filename = f"capital_desk_full_system_backup_{today_ist_str()}.json"
    response.headers["Content-Disposition"] = f"attachment; filename={filename}"
    return response

@auth_admin_bp.route("/api/admin/system_backup/import", methods=["POST"])
@admin_required
def admin_import_system_backup():
    try:
        req_data = request.get_json(force=True)
        if not req_data or "users" not in req_data:
            return jsonify({"error": "Invalid system backup file. Must contain 'users'"}), 400
            
        users = req_data.get("users", {})
        save_users(users)
        
        user_data_map = req_data.get("user_data", {})
        for uname, udata in user_data_map.items():
            if "watchlists" in udata:
                _get_user_dependencies()["save_data"](udata["watchlists"], uname)
            if "portfolios" in udata:
                _get_user_dependencies()["save_portfolios"](udata["portfolios"], uname)
            if "transactions" in udata:
                _get_user_dependencies()["save_user_transactions"](udata["transactions"], uname)
            if "alerts" in udata:
                _get_user_dependencies()["save_user_alerts"](udata["alerts"], uname)
            if "smallcases" in udata:
                _get_user_dependencies()["save_user_smallcases"](udata["smallcases"], uname)
            if "momentum_smallcases" in udata:
                _get_user_dependencies()["save_user_momentum_smallcases"](udata["momentum_smallcases"], uname)
        if "system_settings" in req_data and isinstance(req_data["system_settings"], dict):
            try:
                update_system_settings(req_data["system_settings"])
            except Exception:
                pass
                
        try:
            with open(USERS_EXAMPLE_FILE, "w") as f:
                json.dump(users, f, indent=4)
        except Exception:
            pass

        return jsonify({"success": True, "message": f"Successfully restored {len(users)} users and all data (watchlists, portfolios, transactions, alerts, smallcases)!"})
    except Exception as e:
        return jsonify({"error": str(e)}), 500



@auth_admin_bp.route("/api/user_info")
def get_user_info():
    if "username" in session:
        users = load_users()
        uname = str(session.get("username", "")).lower()
        user_record = users.get(uname, {})
        display_name = user_record.get("username", session.get("username", ""))
        is_admin = bool(user_record.get("is_admin", False) or user_record.get("role") == "admin")
        favorite_tools = user_record.get("favorite_tools", ["trendline", "support", "rectangle", "pricerange"])
        chart_indicators = user_record.get("chart_indicators", None)
        return jsonify({
            "logged_in": True,
            "username": display_name,
            "is_admin": is_admin,
            "favorite_tools": favorite_tools,
            "chart_indicators": chart_indicators
        })
    return jsonify({"logged_in": False}), 401


@auth_admin_bp.route("/api/user/favorite_tools", methods=["POST"])
@login_required
def save_favorite_tools():
    uname = str(session.get("username", "")).lower()
    users = load_users()
    if uname not in users:
        return jsonify({"error": "User not found"}), 404
    data = request.json or {}
    favorite_tools = data.get("favorite_tools", [])
    if not isinstance(favorite_tools, list):
        return jsonify({"error": "Invalid format"}), 400
    users[uname]["favorite_tools"] = favorite_tools
    save_users(users)
    return jsonify({"success": True, "favorite_tools": favorite_tools})


@auth_admin_bp.route("/api/user/chart_indicators", methods=["GET"])
@login_required
def get_user_chart_indicators():
    uname = str(session.get("username", "")).lower()
    users = load_users()
    user_record = users.get(uname, {})
    return jsonify({
        "success": True,
        "indicators": user_record.get("chart_indicators", None)
    })


@auth_admin_bp.route("/api/user/chart_indicators", methods=["POST"])
@login_required
def save_user_chart_indicators():
    uname = str(session.get("username", "")).lower()
    users = load_users()
    if uname not in users:
        return jsonify({"error": "User not found"}), 404
    data = request.json or {}
    indicators = data.get("indicators")
    if not isinstance(indicators, dict):
        return jsonify({"error": "Invalid format"}), 400
    users[uname]["chart_indicators"] = indicators
    save_users(users)
    return jsonify({"success": True, "chart_indicators": indicators})


@auth_admin_bp.route("/api/admin/industries_overview/status", methods=["GET"])
@admin_required
def admin_industries_overview_status():
    from modules.industries_overview import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Industries Overview provider not initialized."}), 500
    return jsonify({
        "success": True,
        "status": provider.get_refresh_status()
    })


@auth_admin_bp.route("/api/admin/industries_overview/refresh", methods=["POST"])
@admin_required
def admin_industries_overview_refresh():
    from modules.industries_overview import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Industries Overview provider not initialized."}), 500
    payload = request.get_json(silent=True) or {}
    force_full = request.args.get("full", "false").lower() in ("true", "1", "yes") or bool(payload.get("full"))
    try:
        res = provider.start_admin_background_refresh(force_full=force_full)
    except TypeError:
        res = provider.start_admin_background_refresh()
    if not res.get("success"):
        return jsonify(res), 400
    return jsonify(res)

@auth_admin_bp.route("/api/admin/shareholding/status", methods=["GET"])
@admin_required
def admin_shareholding_status():
    from modules.shareholding import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Shareholding provider not initialized."}), 500
    return jsonify({
        "success": True,
        "status": provider.get_status()
    })


@auth_admin_bp.route("/api/admin/shareholding/refresh", methods=["POST"])
@admin_required
def admin_shareholding_refresh():
    from modules.shareholding import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Shareholding provider not initialized."}), 500
    payload = request.get_json(silent=True) or {}
    force_full = request.args.get("full", "false").lower() in ("true", "1", "yes") or bool(payload.get("full"))
    try:
        res = provider.start_admin_background_refresh(force_full=force_full)
    except TypeError:
        res = provider.start_admin_background_refresh()
    if not res.get("success"):
        return jsonify(res), 400
    return jsonify(res)



@auth_admin_bp.route("/api/admin/corporate_actions/status", methods=["GET"])
@admin_required
def admin_corporate_actions_status():
    from modules.corporate_actions import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Corporate Actions provider not initialized."}), 500
    return jsonify({
        "success": True,
        "status": provider.get_refresh_status()
    })


@auth_admin_bp.route("/api/admin/corporate_actions/refresh", methods=["POST"])
@admin_required
def admin_corporate_actions_refresh():
    from modules.corporate_actions import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Corporate Actions provider not initialized."}), 500
    payload = request.get_json(silent=True) or {}
    force_full = request.args.get("full", "false").lower() in ("true", "1", "yes") or bool(payload.get("full"))
    try:
        res = provider.start_admin_background_refresh(force_full=force_full)
    except TypeError:
        res = provider.start_admin_background_refresh()
    if not res.get("success"):
        return jsonify(res), 400
    return jsonify(res)


@auth_admin_bp.route("/api/admin/ipos/status", methods=["GET"])
@admin_required
def admin_ipos_status():
    from modules.ipo_tracker.ipo_tracker_provider import get_ipo_refresh_status
    return jsonify({
        "success": True,
        "status": get_ipo_refresh_status()
    })


@auth_admin_bp.route("/api/admin/ipos/refresh", methods=["POST"])
@admin_required
def admin_ipos_refresh():
    from modules.ipo_tracker.ipo_tracker_provider import start_admin_ipo_refresh
    res = start_admin_ipo_refresh()
    if not res.get("success"):
        return jsonify(res), 400
    return jsonify(res)


@auth_admin_bp.route("/api/admin/quarterly_results/status", methods=["GET"])
@admin_required
def admin_quarterly_results_status():
    from modules.quarterly_results import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Quarterly Results provider not initialized."}), 500
    return jsonify({
        "success": True,
        "status": provider.get_refresh_status()
    })


@auth_admin_bp.route("/api/admin/quarterly_results/refresh", methods=["POST"])
@admin_required
def admin_quarterly_results_refresh():
    from modules.quarterly_results import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Quarterly Results provider not initialized."}), 500
    payload = request.get_json(silent=True) or {}
    force_full = request.args.get("full", "false").lower() in ("true", "1", "yes") or bool(payload.get("full"))
    try:
        res = provider.start_admin_background_refresh(force_full=force_full)
    except TypeError:
        res = provider.start_admin_background_refresh()
    if not res.get("success"):
        return jsonify(res), 400
    return jsonify(res)


@auth_admin_bp.route("/api/admin/transactions/status", methods=["GET"])
@admin_required
def admin_transactions_status():
    from modules.transactions import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Transactions provider not initialized."}), 500
    return jsonify({
        "success": True,
        "status": provider.get_sync_status()
    })


@auth_admin_bp.route("/api/admin/transactions/sync", methods=["POST"])
@admin_required
def admin_transactions_sync():
    from modules.transactions import get_provider
    provider = get_provider()
    if not provider:
        return jsonify({"error": "Transactions provider not initialized."}), 500
    payload = request.get_json(silent=True) or {}
    force_full = bool(payload.get("force_full", False))
    if not force_full and request.args.get("force_full"):
        force_full = request.args.get("force_full", "").lower() in ("1", "true", "yes")
    custom_start = payload.get("start_date") or request.args.get("start_date")

    res = provider.start_admin_background_sync(force_full=force_full, custom_start=custom_start)
    if not res.get("success"):
        return jsonify(res), 400
    return jsonify(res)


# ==============================================================================
# PEOPLES / SUPERSTAR INVESTORS DATASET MANAGEMENT
# ==============================================================================
@auth_admin_bp.route("/api/admin/peoples/status", methods=["GET"])
@admin_required
def admin_peoples_status():
    from modules.peoples.peoples_provider import get_peoples_sync_status
    try:
        status = get_peoples_sync_status()
        return jsonify({
            "success": True,
            "status": status
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@auth_admin_bp.route("/api/admin/peoples/sync", methods=["POST"])
@admin_required
def admin_peoples_sync():
    from modules.peoples.peoples_provider import sync_all_investors_delta
    try:
        res = sync_all_investors_delta()
        return jsonify(res)
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


# ==============================================================================
# PRODUCTION JSON FILES DOWNLOAD & MANAGEMENT
# ==============================================================================
def _scan_json_files(include_external_logs=False):
    """Scan all valid JSON files in BASE_DATA_DIR, APP_DATA_DIR, and USER_DATA_DIR."""
    found_files = []
    seen_rel_paths = set()
    dirs_to_scan = [
        ("app_data", APP_DATA_DIR),
        ("user_data", USER_DATA_DIR),
        ("root", BASE_DATA_DIR)
    ]
    for category, base_dir in dirs_to_scan:
        if not os.path.exists(base_dir):
            continue
        for root_dir, _, files in os.walk(base_dir):
            norm_root = root_dir.replace('\\', '/')
            if any(skip in norm_root for skip in ['/venv', '/.git', '/__pycache__', '/site-packages', '/scratch', '/.gemini']):
                continue
            if not include_external_logs and 'external_api_logs' in norm_root:
                continue
            for f in files:
                if f.endswith('.json'):
                    abs_path = os.path.join(root_dir, f)
                    try:
                        rel_path = os.path.relpath(abs_path, BASE_DATA_DIR).replace('\\', '/')
                    except Exception:
                        rel_path = f
                    if rel_path in seen_rel_paths:
                        continue
                    seen_rel_paths.add(rel_path)
                    try:
                        stat = os.stat(abs_path)
                        sz = stat.st_size
                        mtime = stat.st_mtime
                    except Exception:
                        sz = 0
                        mtime = 0
                    if sz < 1024:
                        sz_str = f"{sz} B"
                    elif sz < 1024 * 1024:
                        sz_str = f"{sz / 1024:.1f} KB"
                    else:
                        sz_str = f"{sz / (1024 * 1024):.2f} MB"
                    cat = category
                    if 'drawings' in rel_path:
                        cat = 'drawings'
                    elif 'external_api_logs' in rel_path:
                        cat = 'logs'
                    elif 'user_data' in rel_path:
                        cat = 'user_data'
                    elif 'app_data' in rel_path:
                        cat = 'app_data'
                    else:
                        cat = 'root'
                    found_files.append({
                        "name": f,
                        "rel_path": rel_path,
                        "abs_path": abs_path,
                        "category": cat,
                        "size_bytes": sz,
                        "size_formatted": sz_str,
                        "modified": format_ist_standard(mtime) if mtime else "-"
                    })
    cat_order = {'app_data': 1, 'user_data': 2, 'drawings': 3, 'root': 4, 'logs': 5}
    found_files.sort(key=lambda x: (cat_order.get(x['category'], 99), x['name'].lower()))
    return found_files


@auth_admin_bp.route("/api/admin/json_files/list", methods=["GET"])
@admin_required
def admin_list_json_files():
    include_logs = request.args.get("include_logs", "").lower() in ["1", "true", "yes"]
    files = _scan_json_files(include_external_logs=include_logs)
    
    total_bytes = sum(f["size_bytes"] for f in files)
    if total_bytes < 1024:
        total_formatted = f"{total_bytes} B"
    elif total_bytes < 1024 * 1024:
        total_formatted = f"{total_bytes / 1024:.1f} KB"
    else:
        total_formatted = f"{total_bytes / (1024 * 1024):.2f} MB"
        
    clean_files = []
    for f in files:
        clean_files.append({
            "name": f["name"],
            "rel_path": f["rel_path"],
            "category": f["category"],
            "size_bytes": f["size_bytes"],
            "size_formatted": f["size_formatted"],
            "modified": f["modified"],
            "download_url": f"/api/admin/json_files/download?file={f['rel_path']}"
        })
        
    return jsonify({
        "success": True,
        "total_files": len(clean_files),
        "total_size_bytes": total_bytes,
        "total_size_formatted": total_formatted,
        "files": clean_files
    })


@auth_admin_bp.route("/api/admin/json_files/download", methods=["GET"])
@admin_required
def admin_download_single_json_file():
    rel_path = request.args.get("file", "").strip()
    if not rel_path or not rel_path.endswith(".json"):
        return jsonify({"error": "Invalid or missing file parameter. Must be a .json file."}), 400
    
    clean_rel = rel_path.replace("\\", "/").lstrip("/")
    if ".." in clean_rel or clean_rel.startswith("/"):
        return jsonify({"error": "Access denied: Invalid path traversal."}), 403
        
    abs_path = os.path.abspath(os.path.join(BASE_DATA_DIR, clean_rel))
    allowed_bases = [
        os.path.abspath(BASE_DATA_DIR),
        os.path.abspath(APP_DATA_DIR),
        os.path.abspath(USER_DATA_DIR)
    ]
    if not any(abs_path.startswith(b) for b in allowed_bases):
        return jsonify({"error": "Access denied: Path outside allowed directories."}), 403
        
    if not os.path.exists(abs_path) or not os.path.isfile(abs_path):
        return jsonify({"error": f"File '{clean_rel}' not found on server."}), 404
        
    return send_file(
        abs_path,
        as_attachment=True,
        download_name=os.path.basename(abs_path),
        mimetype="application/json"
    )


@auth_admin_bp.route("/api/admin/json_files/download_all_zip", methods=["GET"])
@admin_required
def admin_download_all_json_zip():
    scope = request.args.get("scope", "core").strip().lower()
    include_logs = (scope == "all" or request.args.get("include_logs", "").lower() in ["1", "true", "yes"])
    
    files = _scan_json_files(include_external_logs=include_logs)
    if scope in ["app_data", "user_data", "drawings", "root"]:
        files = [f for f in files if f["category"] == scope]
        
    if not files:
        return jsonify({"error": "No JSON files found for the requested scope."}), 404
        
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in files:
            if os.path.exists(f["abs_path"]):
                zf.write(f["abs_path"], f["rel_path"])
                
    buf.seek(0)
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    zip_name = f"capital_desk_production_json_files_{scope}_{ts}.zip"
    
    return send_file(
        buf,
        as_attachment=True,
        download_name=zip_name,
        mimetype="application/zip"
    )



# ==============================================================================
# MONGODB DATABASE BACKUP & EXPORT MANAGEMENT
# ==============================================================================

def _mask_mongo_uri(uri):
    """Mask credentials in MongoDB URI string for safe UI display."""
    if not uri:
        return ""
    import re
    return re.sub(r":([^/@:]+)@", r":********@", str(uri))


def _resolve_mongodb_client(custom_uri=None):
    """
    Returns (client, db_instance, is_custom, error_msg, resolved_uri).
    Attempts to connect using custom_uri, or existing db_store.db, or MONGO_URI in environment.
    """
    from pymongo import MongoClient
    import db_store

    # 1. Custom URI provided in request
    if custom_uri and str(custom_uri).strip():
        uri_clean = str(custom_uri).strip()
        try:
            client = MongoClient(uri_clean, serverSelectionTimeoutMS=4000)
            client.admin.command("ping")
            try:
                db_inst = client.get_default_database()
            except Exception:
                db_inst = client.get_database("capital_desk")
            return client, db_inst, True, None, uri_clean
        except Exception as e:
            return None, None, True, f"Could not connect to custom MongoDB URI: {e}", uri_clean

    # 2. Existing active connection in db_store
    if getattr(db_store, "db", None) is not None:
        try:
            db_store.db.command("ping")
            env_uri = getattr(db_store, "_MONGO_URI", "") or os.environ.get("MONGO_URI") or os.environ.get("MONGODB_URI") or ""
            return getattr(db_store, "_client", None), db_store.db, False, None, env_uri
        except Exception:
            pass

    # 3. Environment variable MONGO_URI or MONGODB_URI
    env_uri = os.environ.get("MONGO_URI") or os.environ.get("MONGODB_URI")
    if env_uri and env_uri.strip():
        try:
            client = MongoClient(env_uri.strip(), serverSelectionTimeoutMS=4000)
            client.admin.command("ping")
            try:
                db_inst = client.get_default_database()
            except Exception:
                db_inst = client.get_database("capital_desk")
            return client, db_inst, False, None, env_uri.strip()
        except Exception as e:
            return None, None, False, f"Could not connect to environment MongoDB URI: {e}", env_uri.strip()

    return None, None, False, "MongoDB is not connected. No active MONGO_URI found in environment.", ""


def _export_live_mongo_to_zip(db_inst):
    """Exports all non-system collections from a live MongoDB instance to an in-memory ZIP."""
    import bson.json_util as json_util
    from modules.common.ist_datetime import format_ist_display

    col_names = sorted([c for c in db_inst.list_collection_names() if not c.startswith("system.")])
    buf = io.BytesIO()
    manifest = {
        "database": db_inst.name,
        "exported_at": format_ist_display(),
        "exported_at_iso": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source": "MongoDB Atlas / Live Server",
        "total_collections": len(col_names),
        "total_documents": 0,
        "collections": {}
    }

    total_docs = 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for cname in col_names:
            try:
                docs = list(db_inst[cname].find({}))
                manifest["collections"][cname] = len(docs)
                total_docs += len(docs)
                zf.writestr(f"{cname}.json", json_util.dumps(docs, indent=2))
            except Exception as e:
                manifest["collections"][cname] = f"Error: {e}"

        manifest["total_documents"] = total_docs
        zf.writestr("manifest.json", json.dumps(manifest, indent=2))

        col_summary_lines = "\n".join(f"  - {c}: {manifest['collections'].get(c, 0)} documents" for c in col_names)
        readme = f"""Capital Desk - MongoDB Database Backup
===================================================
Database: {db_inst.name}
Exported At: {manifest['exported_at']}
Total Collections: {len(col_names)}
Total Documents: {total_docs}

Collections Included:
{col_summary_lines}

Restore Instructions:
To restore a collection using mongoimport:
  mongoimport --uri="<YOUR_MONGO_URI>" --collection=<COLLECTION_NAME> --file=<COLLECTION_NAME>.json --jsonArray
"""
        zf.writestr("README.txt", readme)

    buf.seek(0)
    return buf, manifest, total_docs


def _export_live_mongo_to_json(db_inst):
    """Exports all non-system collections from a live MongoDB instance into a single JSON."""
    import bson.json_util as json_util
    from modules.common.ist_datetime import format_ist_display

    col_names = sorted([c for c in db_inst.list_collection_names() if not c.startswith("system.")])
    manifest = {
        "database": db_inst.name,
        "exported_at": format_ist_display(),
        "exported_at_iso": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source": "MongoDB Atlas / Live Server",
        "total_collections": len(col_names),
        "total_documents": 0,
        "collections": {}
    }
    dump_data = {
        "metadata": manifest,
        "collections": {}
    }

    total_docs = 0
    for cname in col_names:
        try:
            docs = list(db_inst[cname].find({}))
            dump_data["collections"][cname] = docs
            manifest["collections"][cname] = len(docs)
            total_docs += len(docs)
        except Exception as e:
            dump_data["collections"][cname] = []
            manifest["collections"][cname] = f"Error: {e}"

    manifest["total_documents"] = total_docs
    return json_util.dumps(dump_data, indent=2), manifest, total_docs


def _export_local_db_as_mongo_zip():
    """Fallback export: reads SQLite & local JSON datasets, formatting them as MongoDB collection JSONs inside a ZIP."""
    import sqlite3
    import bson.json_util as json_util
    from modules.common.ist_datetime import format_ist_display

    collections = {}
    sqlite_path = os.path.join(USER_DATA_DIR, "capital_desk.db")

    # 1. Read SQLite tables
    if os.path.exists(sqlite_path):
        try:
            with sqlite3.connect(sqlite_path) as conn:
                cursor = conn.cursor()
                cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
                tables = [t[0] for t in cursor.fetchall()]
                for tbl in tables:
                    try:
                        cursor.execute(f"SELECT * FROM [{tbl}]")
                        col_names = [d[0] for d in cursor.description]
                        rows = cursor.fetchall()
                        table_docs = []
                        for row in rows:
                            d = dict(zip(col_names, row))
                            if "data" in d and isinstance(d["data"], str):
                                try:
                                    d["data"] = json.loads(d["data"])
                                except Exception:
                                    pass
                            if "_id" not in d and "id" in d:
                                d["_id"] = d["id"]
                            table_docs.append(d)
                        collections[tbl] = table_docs
                    except Exception:
                        pass
        except Exception:
            pass

    # 2. Add users
    users_data = load_users()
    if users_data:
        u_docs = []
        for uname, uinfo in users_data.items():
            doc = dict(uinfo)
            doc["_id"] = uname
            u_docs.append(doc)
        collections["users"] = u_docs

    # 3. Add system settings
    sys_settings = get_system_settings()
    if sys_settings:
        collections["system_settings"] = [{"_id": "global_settings", "settings": sys_settings}]

    # 4. Add custom queries
    cq_path = os.path.join(USER_DATA_DIR, "custom_queries.json")
    if os.path.exists(cq_path):
        try:
            with open(cq_path, "r", encoding="utf-8") as f:
                collections["custom_queries"] = json.load(f)
        except Exception:
            pass

    # 5. Add IPO tracker cache
    ipo_seed = os.path.join(BASE_DATA_DIR, "modules", "ipo_tracker", "seed_ipos.json")
    if os.path.exists(ipo_seed):
        try:
            with open(ipo_seed, "r", encoding="utf-8") as f:
                collections["ipo_tracker_cache"] = [{"_id": "latest", "payload": json.load(f)}]
        except Exception:
            pass

    buf = io.BytesIO()
    manifest = {
        "database": "capital_desk (local_storage_fallback)",
        "exported_at": format_ist_display(),
        "exported_at_iso": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source": "Local SQLite & JSON Storage (MongoDB Collection Format)",
        "total_collections": len(collections),
        "total_documents": sum(len(docs) for docs in collections.values()),
        "collections": {k: len(v) for k, v in collections.items()}
    }

    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for cname, docs in collections.items():
            zf.writestr(f"{cname}.json", json_util.dumps(docs, indent=2))
        zf.writestr("manifest.json", json.dumps(manifest, indent=2))

        col_lines = "\n".join(f"  - {c}: {len(collections[c])} documents" for c in collections)
        readme = f"""Capital Desk - Local Storage Backup (MongoDB Collection Format)
=====================================================================
Database: capital_desk
Exported At: {manifest['exported_at']}
Total Collections: {len(collections)}
Total Documents: {manifest['total_documents']}

Note: This archive was exported from local SQLite & JSON production datasets formatted 
as standard MongoDB collections for easy restoration or migration to MongoDB Atlas.

Collections Included:
{col_lines}

Restore Instructions:
To restore to a MongoDB Atlas cluster using mongoimport:
  mongoimport --uri="<YOUR_MONGO_URI>" --collection=<COLLECTION_NAME> --file=<COLLECTION_NAME>.json --jsonArray
"""
        zf.writestr("README.txt", readme)

    buf.seek(0)
    return buf, manifest, manifest["total_documents"]


@auth_admin_bp.route("/api/admin/mongodb/status", methods=["GET", "POST"])
@admin_required
def admin_mongodb_status():
    custom_uri = None
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        custom_uri = data.get("custom_uri") or data.get("mongo_uri")
    elif request.args.get("custom_uri"):
        custom_uri = request.args.get("custom_uri")

    client, db_inst, is_custom, error_msg, resolved_uri = _resolve_mongodb_client(custom_uri)
    if not db_inst:
        return jsonify({
            "success": True,
            "connected": False,
            "error": error_msg or "MongoDB is not connected.",
            "has_env_uri": bool(os.environ.get("MONGO_URI") or os.environ.get("MONGODB_URI")),
            "is_custom": is_custom
        })

    try:
        col_names = sorted([c for c in db_inst.list_collection_names() if not c.startswith("system.")])
        col_list = []
        total_docs = 0
        for c in col_names:
            try:
                cnt = db_inst[c].count_documents({})
            except Exception:
                try:
                    cnt = db_inst[c].estimated_document_count()
                except Exception:
                    cnt = 0
            col_list.append({"name": c, "count": cnt})
            total_docs += cnt

        return jsonify({
            "success": True,
            "connected": True,
            "database": db_inst.name,
            "masked_uri": _mask_mongo_uri(resolved_uri),
            "total_collections": len(col_names),
            "total_documents": total_docs,
            "collections": col_list,
            "is_custom": is_custom
        })
    except Exception as e:
        return jsonify({
            "success": True,
            "connected": False,
            "error": f"Connected to server but failed listing collections: {e}",
            "masked_uri": _mask_mongo_uri(resolved_uri),
            "is_custom": is_custom
        })


@auth_admin_bp.route("/api/admin/mongodb/export", methods=["GET", "POST"])
@admin_required
def admin_mongodb_export():
    custom_uri = None
    format_type = request.args.get("format", "zip").lower()
    
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        custom_uri = data.get("custom_uri") or data.get("mongo_uri")
        if "format" in data:
            format_type = data["format"].lower()
    if not custom_uri and request.args.get("mongo_uri"):
        custom_uri = request.args.get("mongo_uri")

    client, db_inst, is_custom, error_msg, resolved_uri = _resolve_mongodb_client(custom_uri)
    
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    
    # If live MongoDB is not connected, provide fallback to local storage MongoDB-format export
    if not db_inst:
        if request.args.get("fallback", "").lower() in ["1", "true", "yes"] or not custom_uri:
            buf, manifest, total_docs = _export_local_db_as_mongo_zip()
            zip_name = f"capital_desk_mongodb_local_backup_{ts}.zip"
            return send_file(
                buf,
                as_attachment=True,
                download_name=zip_name,
                mimetype="application/zip"
            )
        return jsonify({"error": error_msg or "MongoDB is not connected. Please provide a valid MONGO_URI."}), 400

    if format_type == "json":
        json_str, manifest, total_docs = _export_live_mongo_to_json(db_inst)
        buf = io.BytesIO(json_str.encode("utf-8"))
        buf.seek(0)
        json_name = f"capital_desk_mongodb_{db_inst.name}_{ts}.json"
        return send_file(
            buf,
            as_attachment=True,
            download_name=json_name,
            mimetype="application/json"
        )
    else:
        buf, manifest, total_docs = _export_live_mongo_to_zip(db_inst)
        zip_name = f"capital_desk_mongodb_{db_inst.name}_{ts}.zip"
        return send_file(
            buf,
            as_attachment=True,
            download_name=zip_name,
            mimetype="application/zip"
        )


@auth_admin_bp.route("/api/admin/mongodb/export_local", methods=["GET"])
@admin_required
def admin_mongodb_export_local():
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    buf, manifest, total_docs = _export_local_db_as_mongo_zip()
    zip_name = f"capital_desk_local_db_mongo_format_{ts}.zip"
    return send_file(
        buf,
        as_attachment=True,
        download_name=zip_name,
        mimetype="application/zip"
    )


@auth_admin_bp.route("/api/admin/mongodb/save_uri", methods=["POST"])
@admin_required
def admin_mongodb_save_uri():
    data = request.get_json(silent=True) or {}
    new_uri = (data.get("mongo_uri") or "").strip()
    if not new_uri:
        return jsonify({"error": "MongoDB URI cannot be empty."}), 400

    from pymongo import MongoClient
    import db_store

    try:
        test_client = MongoClient(new_uri, serverSelectionTimeoutMS=4000)
        test_client.admin.command("ping")
        try:
            test_db = test_client.get_default_database()
        except Exception:
            test_db = test_client.get_database("capital_desk")
    except Exception as e:
        return jsonify({"error": f"Connection test failed: {e}"}), 400

    # Save to environment and .env
    os.environ["MONGO_URI"] = new_uri
    env_file = os.path.join(BASE_DATA_DIR, ".env")
    try:
        content = ""
        if os.path.exists(env_file):
            with open(env_file, "r", encoding="utf-8") as f:
                content = f.read()

        if "MONGO_URI=" in content:
            import re
            content = re.sub(r"MONGO_URI=.*", f"MONGO_URI={new_uri}", content)
        else:
            content += f"\nMONGO_URI={new_uri}\n"

        with open(env_file, "w", encoding="utf-8") as f:
            f.write(content)
    except Exception as e:
        pass

    # Update db_store runtime state
    db_store.db = test_db
    db_store._client = test_client
    db_store._MONGO_URI = new_uri

    return jsonify({
        "success": True,
        "message": f"Successfully connected to MongoDB '{test_db.name}' and saved MONGO_URI to .env!",
        "database": test_db.name,
        "masked_uri": _mask_mongo_uri(new_uri)
    })
